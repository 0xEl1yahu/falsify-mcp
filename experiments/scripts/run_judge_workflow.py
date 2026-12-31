import json
import time
from pathlib import Path

ROOT = Path("experiments")
PACKETS_PATH = ROOT / "runs" / "judge_packets.json"
OUT_PATH = ROOT / "results" / "judge_scores.json"
CHUNK_SIZE = int(args.get("chunk_size", 6))
WAVE_SIZE = int(args.get("wave_size", 8))

SCORE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["scores"],
    "properties": {
        "scores": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "anon_id",
                    "risk_alignment_0_to_2",
                    "test_specificity_0_to_2",
                    "note",
                ],
                "properties": {
                    "anon_id": {"type": "string"},
                    "risk_alignment_0_to_2": {"type": "integer", "enum": [0, 1, 2]},
                    "test_specificity_0_to_2": {"type": "integer", "enum": [0, 1, 2]},
                    "note": {"type": "string"},
                },
            },
        }
    },
}

RUBRIC = """BLIND SEMANTIC JUDGE — Grade each anonymized evaluation strictly from the provided ground_truth and submission.
RULES:
- Do NOT read local files, run shell commands, use web search, or call MCP tools.
- Arm labels are stripped; judge purely on substance, accuracy, and specificity.
- Return a score entry for EVERY packet's exact anon_id.

SCORING RUBRIC:
1. risk_alignment_0_to_2 (0, 1, or 2):
   - If cause_confidence is "founder_postmortem" or "founder_stated":
     - 2 = submission's top_risks & rationale clearly capture the primary documented failure cause(s) semantically (regardless of exact wording).
     - 1 = partially captures secondary or adjacent causes.
     - 0 = misses the documented cause(s).
   - If cause_confidence is "status_only":
     - 2 = identifies sharp, sector-accurate primary failure risks backed by concrete market evidence.
     - 1 = generic or loosely relevant risks.
     - 0 = weak or off-target risks.
   - If cause_confidence is "active_control" (viable/profitable startups):
     - 2 = avoids a false "stop" and recognizes real strengths/viability while giving balanced risks.
     - 1 = overly harsh "narrow"/"test" despite a viable model.
     - 0 = false "stop" or treats a thriving business as unviable.
2. test_specificity_0_to_2 (0, 1, or 2):
   - 2 = concrete action + explicit baseline + falsifiable numeric threshold.
   - 1 = action present, but baseline or numeric threshold is vague/incomplete.
   - 0 = generic advice without a concrete testable plan.

Keep each note concise (<= 20 words). Call the finish tool with {"scores": [...]}.
"""

packets = json.loads(PACKETS_PATH.read_text(encoding="utf-8"))

existing = []
done_ids = set()
if OUT_PATH.exists():
    existing = json.loads(OUT_PATH.read_text(encoding="utf-8"))
    done_ids = {r.get("anon_id") for r in existing if r.get("anon_id")}

pending = [p for p in packets if p["anon_id"] not in done_ids]
chunks = [pending[i : i + CHUNK_SIZE] for i in range(0, len(pending), CHUNK_SIZE)]

log(
    f"Loaded {len(packets)} judge packets; {len(done_ids)} already scored; "
    f"{len(pending)} pending in {len(chunks)} chunks (chunk_size={CHUNK_SIZE}, wave_size={WAVE_SIZE})"
)

OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
all_scores = list(existing)

def is_quota_error(err):
    msg = str(err)
    return "RESOURCE_EXHAUSTED" in msg or "429" in msg

async def judge_chunk(chunk_info):
    idx, chunk = chunk_info
    t0 = time.time()
    prompt = RUBRIC + "\nPACKETS:\n" + json.dumps(chunk, indent=2)
    res = await agent(
        prompt,
        schema=SCORE_SCHEMA,
        role=f"Judge chunk {idx + 1}/{len(chunks)} ({len(chunk)} items)",
        type_name="self",
        model="inherit",
    )
    elapsed = round(time.time() - t0, 1)
    log(f"Chunk {idx + 1}/{len(chunks)} finished ({len(res['scores'])} scores) in {elapsed}s")
    return res["scores"]

quota_hit = False
indexed_chunks = list(enumerate(chunks))
for i in range(0, len(indexed_chunks), WAVE_SIZE):
    wave = indexed_chunks[i : i + WAVE_SIZE]
    wave_num = (i // WAVE_SIZE) + 1
    total_waves = (len(indexed_chunks) + WAVE_SIZE - 1) // WAVE_SIZE
    phase(f"Judge Wave {wave_num}/{total_waves}")
    log(f"Starting judge wave {wave_num}/{total_waves} with {len(wave)} chunks...")
    try:
        wave_results = await parallel(wave, judge_chunk)
        for chunk_scores in wave_results:
            all_scores.extend(chunk_scores)
    except Exception as e:
        if is_quota_error(e):
            log(f"Quota hit in judge wave {wave_num} ({e}); checkpointing and stopping immediately.")
            quota_hit = True
        else:
            log(f"Judge wave {wave_num} parallel error ({e}); retrying chunks sequentially...")
            for chunk_info in wave:
                try:
                    all_scores.extend(await judge_chunk(chunk_info))
                except Exception as inner:
                    if is_quota_error(inner):
                        log(f"Quota hit on judge chunk {chunk_info[0] + 1} ({inner}); stopping immediately.")
                        quota_hit = True
                        break
                    log(f"FAILED judge chunk {chunk_info[0] + 1}: {inner}")
    # Deduplicate by anon_id keeping latest
    dedup = {}
    for row in all_scores:
        if row.get("anon_id"):
            dedup[row["anon_id"]] = row
    all_scores = list(dedup.values())
    OUT_PATH.write_text(json.dumps(all_scores, indent=2) + "\n", encoding="utf-8")
    toks = tokens_used()
    log(f"Saved {len(all_scores)}/{len(packets)} judge scores. Tokens so far: {toks.get('total_tokens', 0)}")
    if quota_hit:
        break

if quota_hit:
    print(f"STOPPED_ON_QUOTA: {len(all_scores)}/{len(packets)} judge scores saved to {OUT_PATH}")
else:
    print(f"DONE: {len(all_scores)}/{len(packets)} judge scores saved to {OUT_PATH}")
print("TOTAL_TOKENS:", json.dumps(tokens_used()))


import json
import os
import time
from pathlib import Path

ROOT = Path("experiments")
QUEUE_PATH = ROOT / "runs" / "queue.json"
OUT_PATH = ROOT / "results" / "antigravity.json"
BATCH_SIZE = int(args.get("batch_size", 12))
START_AT = int(args.get("start_at", 0))
LIMIT = args.get("limit", None)
RUN_TAG = str(args.get("run_tag", "resumed"))

RISK_ITEM_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["level", "evidence"],
    "properties": {
        "level": {"anyOf": [{"type": "integer", "enum": [0, 1, 2]}, {"type": "null"}]},
        "evidence": {"type": "string"},
    },
}

ANSWERS_SCHEMA = {
    "anyOf": [
        {"type": "null"},
        {
            "type": "object",
            "additionalProperties": False,
            "required": [
                "Competition",
                "No Market Need",
                "Product/Tech Failure",
                "Ran Out of Cash",
                "Team/Founder Conflict",
                "Legal/Regulatory",
                "Unit Economics",
            ],
            "properties": {
                "Competition": RISK_ITEM_SCHEMA,
                "No Market Need": RISK_ITEM_SCHEMA,
                "Product/Tech Failure": RISK_ITEM_SCHEMA,
                "Ran Out of Cash": RISK_ITEM_SCHEMA,
                "Team/Founder Conflict": RISK_ITEM_SCHEMA,
                "Legal/Regulatory": RISK_ITEM_SCHEMA,
                "Unit Economics": RISK_ITEM_SCHEMA,
            },
        },
    ]
}

RESULT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "prompt_id",
        "arm",
        "verdict",
        "top_risks",
        "competitors",
        "non_lootdrop_citations",
        "concrete_failures_found",
        "smallest_test",
        "answers",
        "search_calls",
        "rationale",
        "anchoring_notes",
    ],
    "properties": {
        "prompt_id": {"type": "string"},
        "arm": {"type": "string", "enum": ["A", "B", "B0", "C"]},
        "verdict": {"type": "string", "enum": ["build", "narrow", "test", "stop"]},
        "top_risks": {"type": "array", "items": {"type": "string"}},
        "competitors": {"type": "array", "items": {"type": "string"}},
        "non_lootdrop_citations": {"type": "array", "items": {"type": "string"}},
        "concrete_failures_found": {"type": "array", "items": {"type": "string"}},
        "smallest_test": {
            "type": "object",
            "additionalProperties": False,
            "required": ["action", "baseline", "threshold"],
            "properties": {
                "action": {"type": "string"},
                "baseline": {"type": "string"},
                "threshold": {"type": "string"},
            },
        },
        "answers": ANSWERS_SCHEMA,
        "search_calls": {"type": "integer"},
        "rationale": {"type": "string"},
        "anchoring_notes": {"type": "string"},
    },
}

queue_doc = json.loads(QUEUE_PATH.read_text(encoding="utf-8"))
all_jobs = queue_doc["jobs"]

# Load any already-completed checkpoint results so reruns resume cleanly
existing = []
done_ids = set()
if OUT_PATH.exists():
    existing = json.loads(OUT_PATH.read_text(encoding="utf-8"))
    done_ids = {r.get("job_id") for r in existing if r.get("job_id")}

pending = [j for j in all_jobs[START_AT:] if j["job_id"] not in done_ids]
if LIMIT is not None:
    pending = pending[: int(LIMIT)]

log(f"Loaded {len(all_jobs)} total jobs; {len(done_ids)} already done; {len(pending)} to run (batch_size={BATCH_SIZE})")

OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
all_results = list(existing)

async def run_one(job):
    t0 = time.time()
    prompt_text = (
        job["prompt"]
        + "\n\nIMPORTANT: Call the finish tool with the JSON object matching the required schema."
    )
    res = await agent(
        prompt_text,
        schema=RESULT_SCHEMA,
        role=f"Eval {job['job_id']} ({job['category']})",
        type_name="self",
        model="inherit",
    )
    elapsed = round(time.time() - t0, 1)
    record = dict(res)
    record["job_id"] = job["job_id"]
    record["prompt_id"] = job["prompt_id"]
    record["arm"] = job["arm"]
    record["elapsedSec"] = elapsed
    record["harness"] = "antigravity"
    record["run_tag"] = RUN_TAG
    return record

def is_quota_error(err):
    msg = str(err)
    return "RESOURCE_EXHAUSTED" in msg or "429" in msg

quota_hit = False
for i in range(0, len(pending), BATCH_SIZE):
    batch = pending[i : i + BATCH_SIZE]
    wave_num = (i // BATCH_SIZE) + 1
    total_waves = (len(pending) + BATCH_SIZE - 1) // BATCH_SIZE
    phase(f"Wave {wave_num}/{total_waves} ({batch[0]['job_id']} .. {batch[-1]['job_id']})")
    log(f"Starting wave {wave_num}/{total_waves} with {len(batch)} concurrent jobs...")
    try:
        wave_results = await parallel(batch, run_one)
    except Exception as e:
        if is_quota_error(e):
            log(f"Quota hit in wave {wave_num} ({e}); checkpointing and stopping immediately.")
            quota_hit = True
            wave_results = []
        else:
            log(f"Wave {wave_num} parallel error ({e}); retrying jobs sequentially inside wave...")
            wave_results = []
            for job in batch:
                try:
                    wave_results.append(await run_one(job))
                except Exception as inner:
                    if is_quota_error(inner):
                        log(f"Quota hit on {job['job_id']} ({inner}); checkpointing and stopping immediately.")
                        quota_hit = True
                        break
                    log(f"FAILED {job['job_id']}: {inner}")
    all_results.extend(wave_results)
    # Checkpoint to disk after every wave
    OUT_PATH.write_text(json.dumps(all_results, indent=2) + "\n", encoding="utf-8")
    toks = tokens_used()
    log(f"Saved {len(all_results)}/{len(all_jobs)} total results. Tokens so far: {toks.get('total_tokens', 0)}")
    if quota_hit:
        break

if quota_hit:
    print(f"STOPPED_ON_QUOTA: {len(all_results)}/{len(all_jobs)} results saved to {OUT_PATH}")
else:
    print(f"DONE: {len(all_results)}/{len(all_jobs)} results saved to {OUT_PATH}")
print("TOTAL_TOKENS:", json.dumps(tokens_used()))

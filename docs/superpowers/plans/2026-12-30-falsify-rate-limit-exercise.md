# Lab • When should Falsify say “try again later”?

[Design contract](../specs/2026-12-30-falsify-rest-api-design.md#local-rate-limits) · [Return to the implementation plan](2026-12-30-falsify-rest-api.md)

**Start here even if the HTTP routes do not exist yet.** Work through one blank at a time. The first test needs only Node. Later exercises use the REST adapter from Tasks 3–5. Each `blank(...)` throws until you replace that call with your own expression or statement. Leave the assertions in place.

## 1 • Predict a burst on paper

Pretend one route accepts two requests in a 5,000 ms window. The first accepted request starts the window at 100 ms. Use a clock that you control. Write what you expect before running a test.

| Time in ms | Decision | Slots left | Next reset in ms | Retry-After in seconds if rejected |
| ---: | --- | ---: | ---: | ---: |
| 100 | admit | 1 | 5100 | — |
| 200 | ____ | ____ | ____ | ____ |
| 3850 | ____ | ____ | ____ | ____ |
| 5099 | ____ | ____ | ____ | ____ |
| 5100 | ____ | ____ | ____ | ____ |

What would happen if every failed retry moved the deadline? Which two rows catch that mistake?

## 2 • Build one counter without HTTP

Open [src/rest/rate-limit.ts](../../../src/rest/rate-limit.ts). Replace a single `blank(...)` call at a time. The first check runs when a route creates the limiter. The rest run each time it receives an attempt. Keep the clock injectable so you can test the deadline immediately. Remove the helper after G.

**Hints if you get stuck**

- A. Throw `RangeError` when either setting fails the positive safe integer check. The constructor runs once per route at startup.
- B–D. Time zero is valid. Check explicitly for an uninitialized deadline. Decide which window owns the exact deadline. TypeScript should know the deadline is defined after the branch.
- E–G. What is the count immediately before the last allowed call? How many seconds should a caller wait when 1 ms remains? Check which return path can reach G.

## 3 • Make the clock prove your answer

Run the [starter test](../../../tests/scaffold/rest-rate-limit.test.ts) from the repository root.

```sh
node --test tests/scaffold/rest-rate-limit.test.ts
```

Expect `Fill in A` on your first run. Keep this command beside the editor and rerun it after replacing each blank. The clock advances only when the test changes it.

Write the next three tests yourself.

- [ ] `bad policy fails at startup` covers zero, negative, fractional, infinite and unsafe integers for each setting. Expect RangeError.
- [ ] `two callers at time zero` uses a limit of one, then calls twice at 0 ms. Expect one admission. Advance well past several windows and expect a fresh allowance with no accumulated credit.
- [ ] `planning cannot consume the scoring budget` creates two instances against the same clock. Exhaust the first and prove the second still accepts its own first request.

**Pause for review.** Explain which variables survive the next call to `take()`. If creating a new limiter inside every request always allows it, where should the two instances live?

## 4 • Turn decisions into safe HTTP errors

After the two POST routes work, use the existing REST JSON writer in `src/rest/rest.ts`. This is a sketch of the admission point inside `handleRest`. Fill in the pseudocode in the context of your actual route branches. Each route owns a long-lived limiter. Give the integration test a way to supply two fresh limiters with the same fake clock.

```text
shared access check → exact path → allowed method
GET framework or MCP → existing dispatch

matching REST POST
  decision = ____                        # choose this route's counter and call it once
  if ____                                # narrow the Decision union
    set Retry-After to ____              # which unit goes on the wire?
    set Connection to close
    sendJson(res, ____, ____)            # status and safe error object from the spec
    return ____                          # prevent a second handler from sending a response
  await serveJson(req, res, run)
  return true
```

Use the spec's [error table](../specs/2026-12-30-falsify-rest-api-design.md#errors-and-compatibility) to complete this second exercise. Assume each row starts with a fresh allowance unless it says exhausted.

| Input or failure | HTTP | Code or body status | What must the caller change? |
| --- | --- | --- | --- |
| JSON text ends halfway through an object | ____ | ____ | ____ |
| Valid JSON, `answers.buyer_pain.level` is 7 | ____ | ____ | ____ |
| Local window exhausted, 1,250 ms left, broken JSON | ____ | ____ | ____ |
| Valid assessment, category reader throws after fallback | ____ | ____ | ____ |
| Unexpected application exception outside guidance | ____ | ____ | ____ |

**Error boundary exercise.** For the validation row, fill in a safe dotted path and an allowed-level message. For the unexpected exception row, throw an error containing a distinctive fake string. Assert the client cannot find that string anywhere in the serialized response. Check the connection is writable and headers have not already gone out before sending an error. For a disconnected client, stop writing.

## 5 • Prove the request stops in the right place

After promoting the [HTTP exercise](../../../tests/scaffold/rest-http.test.ts) in Task 1, in `tests/api/rest-http.test.ts` mount the REST handler on a local ephemeral listener. Give both POSTs a test-only allowance of two attempts per five seconds. Use no category for successful calls. Keep the clock fixed until you deliberately advance it.

- [ ] Admit a plan with an idea. Send malformed JSON next. Expect 200 then 400. The second call has used the remaining slot.
- [ ] Advance 3,750 ms. Send another malformed plan. Expect 429, `Retry-After: 2`, `Cache-Control: no-store` and `error.code === 'rate_limited'`. Assert the body lacks a proposal and validation issues. A counting dispatch callback must see zero additional invocations.
- [ ] While planning is blocked, GET the framework and POST an assessment with `{"answers":{}}`. Both should give 200. Check HTTP MCP still lists both tools.
- [ ] Check the wrong method still gives 405. Check the shared Origin guard still gives 403. On a fresh budget, these requests must leave both planning slots available.
- [ ] Send three valid POSTs together on a fresh two-slot listener. Sort the status codes and assert `[200, 200, 429]`. Check a different `X-Forwarded-For` value leaves the same shared budget.
- [ ] Advance to one millisecond before the deadline and assert a one-second delay. At the deadline, send a valid plan and assert 200 with no Retry-After header.
- [ ] Simulate a category reader rejecting with an upstream 429 through the adapter's injected reader. Expect 200 partial, a safe warning and no local retry header. Check a usable enrichment fallback separately.

Once all four counter tests pass, move the file from `tests/scaffold/rest-rate-limit.test.ts` to `tests/unit/rest-rate-limit.test.ts` (the relative `../../src/rest/rate-limit.ts` import stays the same). This brings the test into the normal offline suite. Run `node --test tests/api/rest*.test.ts tests/unit/rest*.test.ts`, then `npm test`. Review any failed assertion against the request order before changing the expected values.

## 6 • Pick the policy

Fill in the four blanks in the [design table](../specs/2026-12-30-falsify-rest-api-design.md#local-rate-limits). Supply those values once when starting the HTTP listener. Keep test limits independent so the tests stay fast. Convert your chosen seconds to milliseconds once at startup.

- How many ideas should you be able to compare in one sitting? ____
- How many times might you rescore a single idea as you gather evidence? ____
- What happens when two local applications share the same allowance? ____
- Which problem could still occur if many requests start just before and just after reset? ____

**Ready for review** when you can explain how an admitted invalid request, a locally blocked request and a failed upstream request lead to three different responses. Bring the focused diff and your test output.

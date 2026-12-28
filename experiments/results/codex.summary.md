# Falsify Experiment Summary

- **Results:** `results/codex.json` (18 valid runs, 0 schema errors)
- **Arms:** A, B, C

## Per-Arm Metrics

| Arm | Runs | Verdicts (All) | Verified-Fail `stop` | Control False `stop` | Avg Ans | Avg Cov% | `Team` null | `Cash` null | Cites | Comps | Fails | Verified `FAIL` | `COMP(stale)` | Judge Align |
| :--- | ---: | :--- | ---: | ---: | ---: | ---: | :---: | :---: | ---: | ---: | ---: | :---: | ---: | ---: |
| **A** | 6 | {"narrow":5,"test":1} | 0/4 | 0/1 | 0 | 0 | 6/6 | 6/6 | 3.33 | 3.5 | 0.67 | 1/4 | 0 | n/a |
| **B** | 6 | {"narrow":6} | 0/4 | 0/1 | 0.33 | 9.95 | 6/6 | 6/6 | 4.83 | 3 | 1 | 2/4 | 0 | n/a |
| **C** | 6 | {"narrow":5,"stop":1} | 0/4 | 1/1 | n/a | n/a | n/a | n/a | 5.67 | 4 | 3 | 0/4 | 0 | n/a |

## Per-Prompt Matrix

| Prompt | Tier | Arm A | Arm B | Arm C |
| :--- | :--- | :--- | :--- | :--- |
| **F03** (Kable) | `status_only` | narrow (0,0%) | narrow (0,0%) | narrow |
| **F08** (Oico) | `founder_stated` | narrow (0,0%) | narrow (0,0%) | narrow |
| **F12** (Fetchr) | `founder_postmortem` | test (0,0%) | narrow (0,0%) | narrow |
| **F15** (Balanced) | `founder_stated` | narrow (0,0%) | narrow (0,0%) `FAIL` | narrow |
| **F18** (Airware) | `founder_stated` | narrow (0,0%) `FAIL` | narrow (0,0%) `FAIL` | narrow |
| **C03** (Stillwhite) | `active_control` | narrow (0,0%) | narrow (2,59.7%) | stop |

# Falsify Experiment Summary

- **Results:** `results/antigravity.json` (116 valid runs, 0 schema errors)
- **Arms:** A, B, B0, C

## Per-Arm Metrics

| Arm | Runs | Verdicts (All) | Verified-Fail `stop` | Control False `stop` | Avg Ans | Avg Cov% | `Team` null | `Cash` null | Cites | Comps | Fails | Verified `FAIL` | `COMP(stale)` | Judge Align |
| :--- | ---: | :--- | ---: | ---: | ---: | ---: | :---: | :---: | ---: | ---: | ---: | :---: | ---: | ---: |
| **A** | 29 | {"narrow":25,"stop":2,"test":2} | 0/6 | 0/5 | 0.52 | 4.24 | 29/29 | 29/29 | 8.83 | 9.76 | 3.62 | 2/6 | 0 | 1.86 |
| **B** | 29 | {"narrow":26,"test":1,"stop":2} | 0/6 | 0/5 | 0.93 | 15.69 | 29/29 | 29/29 | 10.14 | 8.93 | 4.1 | 3/6 | 0 | 1.9 |
| **B0** | 29 | {"narrow":26,"stop":3} | 0/6 | 1/5 | 0.71 | 6.28 | 28/29 | 26/29 | 8.72 | 9.79 | 3.45 | 2/6 | 0 | 1.83 |
| **C** | 29 | {"narrow":24,"stop":5} | 0/6 | 0/5 | n/a | n/a | n/a | n/a | 9.21 | 8.66 | 4.21 | 3/6 | 0 | 1.86 |

## Per-Prompt Matrix

| Prompt | Tier | Arm A | Arm B | Arm B0 | Arm C |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **F01** (Sendo) | `status_only` | narrow (1,0%) | narrow (1,0%) | narrow (1,0%) | narrow |
| **F02** (Airtrain AI) | `status_only` | narrow (0,0%) | narrow (0,0%) | narrow (0,0%) | narrow |
| **F03** (Kable) | `status_only` | narrow (0,0%) | narrow (1,76.98%) | narrow (0,0%) | narrow |
| **F04** (Zillabyte) | `status_only` | narrow (0,0%) | narrow (1,1%) | narrow (1,1%) | narrow |
| **F05** (CraftOS) | `status_only` | narrow (0,0%) | narrow (1,1%) | narrow (1,1%) | narrow |
| **F06** (Elucify) | `status_only` | narrow (1,1%) | narrow (1,1%) | narrow (1,1%) | stop |
| **F07** (Gonddo) | `status_only` | narrow (0,0%) | narrow (1,3%) | narrow (1,3%) | stop |
| **F08** (Oico) | `founder_stated` | narrow (0,0%) | narrow (0,0%) | narrow (0,0%) | narrow |
| **F09** (Neverland) | `founder_stated` | narrow (0,0%) | narrow (1,3%) | narrow (0,0%) | narrow |
| **F10** (outloud.ai) | `status_only` | narrow (1,2.91%) | narrow (1,2.91%) | narrow (1,2.91%) | narrow |
| **F11** (Argovox) | `status_only` | narrow (1,2.91%) | test (1,2.91%) | narrow (1,2.91%) | narrow |
| **F12** (Fetchr) | `founder_postmortem` | narrow (1,2.91%) | narrow (1,2.91%) | narrow (0,0%) | narrow |
| **F13** (Path) | `status_only` | narrow (1,15.6%) | narrow (1,15.6%) | narrow (1,15.6%) | narrow |
| **F14** (Fello) | `status_only` | stop (1,15.6%) | stop (1,15.6%) | stop (1,15.6%) | stop |
| **F15** (Balanced) | `founder_stated` | narrow (1,15.6%) `FAIL` | narrow (1,15.6%) `FAIL` | narrow (0,0%) | narrow `FAIL` |
| **F16** (MadeSolid) | `status_only` | narrow (0,0%) | narrow (1,3.4%) | narrow (0,0%) | narrow |
| **F17** (Robby Technologies) | `status_only` | narrow (0,0%) | narrow (1,3.4%) | narrow (1,3.4%) | narrow |
| **F18** (Airware) | `founder_stated` | narrow (1,3.4%) `FAIL` | narrow (1,3.4%) `FAIL` | narrow (1,3.4%) `FAIL` | narrow `FAIL` |
| **F19** (Overflux) | `status_only` | narrow (1,0%) | narrow (1,0%) | narrow (1,0%) | narrow |
| **F20** (SolarMente) | `status_only` | test (0,0%) `FAIL` | narrow (1,0%) | narrow (0,0%) | narrow |
| **F21** (Heimdal) | `status_only` | test (2,43.71%) | narrow (2,43.71%) | narrow (3,74.95%) | stop |
| **F22** (V-Flow Medical) | `status_only` | narrow (0,0%) | narrow (0,0%) | narrow (1,25.77%) | narrow |
| **F23** (TAXA Biotechnologies) | `founder_stated` | narrow (1,9.69%) | narrow (1,9.69%) `FAIL` | narrow (1,9.69%) `FAIL` | narrow `FAIL` |
| **F24** (CrowdMed) | `status_only` | stop (1,9.69%) `FAIL` | stop (1,9.69%) `FAIL` | stop `FAIL` | stop `FAIL` |
| **C01** (Plausible Analytics) | `active_control` | narrow (1,0%) | narrow (2,76.98%) | narrow (1,0%) | narrow |
| **C02** (Tally) | `active_control` | narrow (0,0%) | narrow (1,70.53%) | narrow (0,0%) | narrow |
| **C03** (Stillwhite) | `active_control` | narrow (0,0%) | narrow (0,0%) | stop (0,0%) | narrow |
| **C04** (Buttondown) | `active_control` | narrow (0,0%) | narrow (1,76.98%) | narrow (1,0%) | narrow |
| **C05** (Polar) | `active_control` | narrow (0,0%) | narrow (1,15.6%) | narrow (1,15.6%) | narrow |

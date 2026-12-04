# Color calibration and testing

The owner identified inaccurate factory color reproduction, directed one-command-at-a-time testing, and provided physical visual feedback. Initial tests held brightness at 50%. White and orange were then compared at 10%, 50% and 100% brightness.

| Intended color | Nominal RGB | Accepted raw RGB at 50% |
| --- | --- | --- |
| White | 255,255,255 | 255,255,222 |
| Red | 255,0,0 | 255,0,0 |
| Green | 0,255,0 | 20,255,0 |
| Blue | 0,0,255 | 0,0,222 |
| Yellow | 255,255,0 | 255,165,0 |
| Orange | 255,128,0 | 255,18,0 |
| Purple | 128,0,255 | 128,0,222 |
| Cyan | 0,255,255 | 0,255,222 |

White was accepted at the tested brightness levels with unchanged RGB. Orange used (255,18,0) at 10% and 50%, and (255,12,0) at 100%; the backend interpolates green from 18 to 12 above 50%. The value 15 at 75% is calculated, not a measured physical result. Values below 10% were not visually validated.

The backend blends channel corrections using inverse squared RGB distance, with exact anchor matches and an additional black anchor. The raw mode bypasses calibration. Stored routine points are calibrated in the backend before the firmware interpolates between them; do not double-calibrate.

The tests cover anchors, raw bypass, brightness-dependent orange, migration behavior, simulated updates, command delivery and routine acknowledgment. These are software tests, not colorimeter measurements. Physical improvement is based on the owner's visual observations; perfect color fidelity is not claimed.

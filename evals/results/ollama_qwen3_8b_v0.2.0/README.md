# Qwen3 8B on version 0.2.0 (stopped after one case)

Version 0.2.0 refused repeated attempts but had no limit on refusals. On the first case, the model made two real runs, then sent the same broken attempt 26 more times, was refused each time, and stopped at the 30-turn limit after 30 minutes. The run was stopped there, since the rest would have shown the same thing. Version 0.2.1 ends a case after three refused repeats in a row.

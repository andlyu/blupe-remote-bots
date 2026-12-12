# Astra 6.3 on the BluPe playground

December 11, 2026 Pacific. The request “Hey, lets connect 6.3 Astra to the playground” and adopted AGENTS.md select the [shared harness and authorization contract](../integration-harness/COMPLETION-CHECKLIST.md#authorization-granted-by-using-this-harness). The researcher chose Ultra reasoning with Fast speed and Extra High selectable, and retired 6.2 from the chooser.

[Open Astra](https://playground.blupe.io/?model=astra) · [Source](https://github.com/andlyu/blupe-remote-bots) · [Model documentation](https://developers.openai.com/api/docs/models/gpt-6.3-astra)

## Model release checks

- [x] The existing Astra policy uses the requested OpenAI identifier `gpt-6.3-astra`. The signed-in Codex 0.177.1 catalog returned that alias, including `ultra` and `xhigh`. No immutable snapshot was reported. The hosted subscription catalog is the source for available efforts.
- [x] Model-only verification with the staged subscription executor, Fast enabled and the normal decision schema. A synthetic blue square produced the correct color, action `done` and all targets null at Ultra (4.764 s) and Extra High (5.320 s). These times measure one synthetic request each.
- [x] Shared regression tests check 6.3 defaults, the Ultra reset, Extra High persistence and the 6.2 migration. Old 6.2 browser links open the visibly selected 6.3 model before launch. Model suggestions omit Astra 6.2. Historic labels and explicit backend IDs stay exact. Other approaches keep their existing selection rules.
- [x] Focused shared Python tests passed (115 tests and 29 subtests), as did 20 picker and entry tests. The broader JavaScript suite passed 381 tests with one existing replay timing failure at test_replay_history_ui.cjs line 39, reproduced on 5d8e056c.
- [ ] Physical evaluation, motion timing, live footage, runner attribution, task outcome and immediate and historical replay remain unverified for 6.3. This release changes model selection only. There was no simulation, robot transport, identity submission or recording in the model checks. No visibility exceptions.

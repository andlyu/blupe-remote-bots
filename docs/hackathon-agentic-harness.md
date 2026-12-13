# Hackathon contest · Build an agentic harness for BluPe

*Organizer draft v0.17 · One of three hackathon contests*

**Where does the BluPe starter fall short, and what could you combine or invent to improve it?** Start anywhere on the graph. Show how well your harness handles a familiar scene and a surprise setup.

## 1. What can you do?

```mermaid
flowchart LR
    A["Agentic robotics"] --> O["Operator · acts during a run"]
    A --> E["Engineer · builds what the robot runs"]
    O --> D["Direct motor control · GPT-6 Astra on RoboDojo"]
    O --> S["Orchestrate skills · Gemini Robotics ER 2"]
    E --> P["Write a program · Graph-as-Policy"]
    E --> L["Train a policy · Eureka"]
```

Adapted from Jack’s [original post](https://x.com/JacklouisP/status/2131002763827921167) and [guide to the four approaches](https://x.com/JacklouisP/status/2130329499149451609).

### Public starter repositories

See how three approaches handle the same task, “Put the block in the box.”

| Approach | Public repository | Where to start |
| --- | --- | --- |
| Direct motor control with GPT-6 Astra | [BluPe Remote Bots](https://github.com/andlyu/blupe-remote-bots) | Launch the local playground with `./run-codex.sh` and enter the task as your prompt. |
| Orchestrate skills | [Gemini Robotics ER 2](https://github.com/andlyu/blupe-gemini-er2) | Open **Task examples** and follow the block-to-box walkthrough to see how robot feedback guides each decision. |
| Write a program | [Graph-as-Policy](https://github.com/andlyu/blupe-graph-as-policy) | Trace the [block-to-box workflow](https://github.com/andlyu/blupe-graph-as-policy/blob/main/workflows/robohouse-block-in-box/workflow.json) to see how it checks the grasp and verifies placement. |

### Four ways to build on a baseline

We’ll set up a baseline for each approach. Your challenge is to build an agentic harness that improves on one or more of them.

**A) Improve on one approach.** Take the starter’s pickup program and teach it to spot an empty grasp, locate the object again, and try a different angle.

**B) Combine approaches.** For “Put everything in the box,” try having Astra choose the next object and Dream-1 pick it up and place it. Can Astra tell when Dream-1 needs help?

**C) Create a scorer.** Build a replay judge that checks whether a structure stands after the gripper lets go. Have it cite the moment that supports its verdict.

**D) Collect data.** Record successful and failed attempts to uncap a pen. Label where the cap slips, then use the examples to train a small policy or improve the starter’s grasp.

## 2. Two scenes, open prompts

Anyone can look at the scene on the website and write a task for the arms using the objects in view.

- **Known scene.** Teams can practice on this setup during the hackathon. At judging time, anyone can suggest a reasonable task using the objects in view.
- **Unknown scene.** Organizers reveal the setup after teams submit their harnesses. Anyone can inspect the scene and write a prompt on the spot.

### Five example prompts

| Prompt | Visible progress | What completion looks like |
| --- | --- | --- |
| Open a pen and write something on paper | Opens the pen | Opens it and writes a character or word a viewer can read |
| Perform a gesture for the audience. Wave, do a dance, or salute. | Strikes a starting pose or begins the movement | The audience can recognize the gesture from the motion alone |
| Build a structure | Assembles pieces but still supports them | The structure stands on its own after the gripper withdraws |
| **Known scene – open prompt** · “Put everything in the box.” | Puts some of the loose objects in the box | All loose objects are inside the box when the gripper withdraws |
| **Unknown scene** · “Build a bridge with the blocks, then slide the cup underneath.” | Builds a freestanding bridge | Slides the cup under the bridge while it stays standing |

For more prompt ideas, browse the [Meta-World benchmark tasks](https://metaworld.farama.org/benchmark/task_descriptions/).

## 3. Submit a website that runs your method

Submit a link to a working website where another participant can inspect the scene, enter a prompt, and click **Run** to launch your method on the physical arms at **Jetson** or **RoboHouse**. Show the live run and its replay on the site. BluPe already dispatches runs and matches replays to episode IDs. [BluPe Integration Harness](https://github.com/andlyu/blupe-remote-bots/tree/codex/hackathon-agentic-harness/codex-runner/integration-harness)

## 4. Blind comparison and judging rubric

**Baseline vs. actual.** A participant launches both versions from the shared BluPe site. The baseline and the submitted method run on the physical arms at Jetson and RoboHouse with the same prompt and matching setups. Randomize which station runs each version. Hide team names, model names, and the baseline assignment.

**Audience vote.** Viewers watch both physical runs side by side, live or on replay, and answer “Which arm did the task better?” They choose **A, B, or tie**. After voting closes, reveal the baseline, show the vote split, and present the method on the website using a key moment from the runs. Keep teams anonymous.

**Score the submission.** Judges use the comparison and presentation to rate each criterion from 1 to 10. The weighted average gives a final score out of 10. Automatic scores stay private to organizers.

| Criterion | What judges look for | Strong (9–10) | Weak (1–4) |
| --- | --- | --- | --- |
| **Success (40%)** | How much did the submission improve on the baseline? | The runs show a clear gain on a task the baseline struggled with. | The model performs only slightly better than the baseline, or worse. |
| **Technical complexity (35%)** | How clearly does the BluPe Playground demo show how the team used an insight about models, robotics, simulation, or a combination of models? | The method addresses a key model limitation. The presentation explains why it could scale to harder tasks. | A workaround solves one specific case and fails to generalize. |
| **Creativity (25%)** | Did the team spot a loophole in the task rules, use the environment in a surprising way, or combine models creatively? | The prompt asks the robot to write on paper. It holds the pen still and moves the paper under the tip to form letters. | The submission repeats a standard tutorial setup. |

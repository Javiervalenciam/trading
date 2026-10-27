# 7 Jev Skills Everyone Building AI Agents Should Know 

**Author**: K2S ([@k2sbhai](https://x.com/k2sbhai))
**Date**: 2026-09-20
**Source**: https://x.com/k2sbhai/status/2101657436696547773

---

![Cover](https://pbs.twimg.com/media/HSqVpIjasAAyEUV.jpg)

---

Jev launched only a few days ago - and developers are already building around it

- Browser agents
- Coding agents
- Context management
- Model routing
- Skill selection
- Computer use
- Code review

They all need to make small decisions

- Which model
- Which skill
- What context to keep
- Continue or stop

Jev turns these decisions into structured answers with probabilities

---

## The 7 Jev skills getting the most attention

---

These aren’t seven random ideas. They are seven places where an AI system repeatedly needs a small decision. That is where Jev fits

## Three question types

The interface is small. You give Jev** state + questions**. The questions can be:

Your code owns the workflow. Jev supplies the judgment. Multiple questions can be evaluated together and returned as typed answers with probabilities.

---

##  1. Browser Agent

A browser agent constantly needs to answer: which element to interact with, what to do next, whether the task is finished, and whether it is stuck.A traditional agent can send the whole screen to a large model every step. That works. It can also be slow and expensive. The Jev approach is different:

The community project browser-use/jev-ultrafast follows this architecture. Jev chooses the operation and target. Another model is used only when actual text needs to be generated. The headline demo searches Google Flights from Zürich to London in about 7.1 seconds

A simple decision could look like:

The big model doesn’t have to reason about every click. Jev handles the small decisions. The larger model stays focused on generation or complex reasoning.

---

## 2. Context Compaction

Coding agents remember everything: searches, files, tool calls, terminal output, intermediate results. After a long session the context becomes massive, and you pay for that context repeatedly.A Jev-based compaction layer can ask: does this result still matter? Should this tool call remain in context? Then your code can decide KEEP, DROP, or TRUNCATE.

Projects such as fast-jev-compaction use Jev to judge which parts of an agent session remain useful instead of relying entirely on generative summarization

This is one of the first use cases worth testing. You don’t replace the main model. You stop it from rereading information that no longer matters.

---

## 3. Skill Selection

This becomes important when an agent collects many skills. Imagine 50 skills, 30 tools, 15 MCP servers, and 10 specialist workflows. The problem changes from “can the agent perform the task?” to “which capability should it use?

”Example request: “Build a landing page and deploy it.” Available skills might include frontend, React, design, GitHub, Vercel, database, testing, and research. Jev can evaluate which skills are relevant before the expensive agent starts working. SkillRanker-style tools use Jev to rank or select skills and can abstain instead of forcing a bad match.

Five skills are easy to manage manually. Five hundred are not.

---

## 4. Model Routing

You don’t need a frontier model for every request. Some tasks are simple. Some need a stronger model. Some need a specialist.

Community routers already place Jev in front of model-selection for coding-agent turns.

Jev doesn’t need to become the main model. It can become the traffic controller.

---

## 5. Computer Use

Browser automation is one version of this problem. The harder version is controlling an actual computer: desktop apps, buttons, menus, fields, windows, system dialogs.

typesafe-computer-use uses OCR and accessibility information to construct available screen actions, then asks Jev what should happen next.

The decision model doesn’t need to stare at a screenshot and write an explanation. It receives structured information about what is available. Useful safety defaults: dry-run behavior, stop on low confidence, stop on repeated no-ops, and cap maximum steps.

---

## 6. Agent Supervision

Sometimes the question is not “what should the agent do?” It is “is the agent doing the right thing?”

Foreman-style projects use this with Codex: Jev evaluates yes/no questions about the worker’s progress, while deterministic code decides whether to continue, verify, steer, retry, finish, or escalate. Jev judges. Your code controls the consequences. You don’t want the model supervising itself and then giving itself permission to continue.

---

## 7. Code Review

Not “here’s a 2,000-line diff, write me a review.” Split review into small questions:

- Does this expose a secret?
- Did authentication logic change?
- Was a security check removed?
- Were tests deleted?
- Is there a risky database operation?
- Did payment logic change?
- Does this need human review?

jev-review-style tools inspect diffs through staged checks and produce structured findings instead of one giant generative review.


Jev does not replace the engineer. It makes the engineer spend less time on obviously low-risk changes and more time on the ones that deserve attention.

---

## The pattern behind all 7

---

All seven reduce to the same architecture:

Jev is not trying to become the smartest chatbot in the stack. It is becoming a small decision layer around the rest of the stack.

---

## What makes Jev different from normal structured output?

You could ask a normal LLM to return {"action": "click"}. You are still using a text-generating model and asking your application to consume generated output.

Jev starts with the decision space. You define choice, score, or noul, and the model returns the corresponding typed result with probabilities. That is TypeSafe’s distinction between System One models and conventional language models. “Cannot hallucinate” means the answer stays inside the schema you defined, not that the answer is always right.

---

## Cost

TypeSafe currently lists Jev at **$42 per billion input tokens**, or $0.042 per million, with output tokens free.

That changes the economics of repetitive decisions. 100 decisions is one thing. 10,000 decisions a day is another. Cheap decisions do not automatically mean cheap systems:

- Input still costs money
- Other models may still generate text
- Browser or computer-use systems may need a separate model for typing
- A wrong cheap decision can send an expensive agent down the wrong path

The goal is not “use Jev everywhere.” The goal is “use Jev where the job is actually a decision.”

---

## Setup

Basic API:

POST https://api.typesafe.ai/v1/systemone

with model, state, and questions

---

## The mistake to avoid

Don’t ask Jev vague questions

Your options, criteria, and thresholds matter. Your application should define what happens after the answer:

Don’t confuse confidence with truth. A highly confident wrong decision is still wrong. Log decision, probability, confidence, and actual outcome. Then tune the workflow against real data.

---

## Don’t blindly install community projects

This ecosystem is extremely new. Many popular Jev tools were created in the week of launch. Several send prompts, diffs, tool inputs, or on-screen information to TypeSafe, depending on the workflow.

Before putting private code or production credentials into one:

- Read the source
- Check what data leaves your machine
- Use a dedicated API key
- Start in dry-run mode
- Set confidence thresholds
- Limit maximum actions

---

## What to build first

If you already have an AI agent, don’t replace the main model. Look for the smallest repeated decisions first:

1. Context pruning
1. Model routing
1. Tool selection
1. Skill selection
1. Agent supervision
1. Code review gates
1. Browser / computer actions

Then measure cost, latency, and error rate before and after. If Jev saves money but increases bad decisions, the optimization failed. If it reduces latency while keeping outcome quality, that’s useful. If it lets the expensive model focus only on decisions that need deep reasoning, that’s where the architecture gets interesting.

---

## The bigger idea

The first wave of AI agents was built around one huge model doing everything - reason, choose, write, call tools, review itself and repeat

Jev points toward a different split - the big model becomes more selective, while Jev becomes the decision layer around it

Don’t use a frontier model to write a paragraph when your software only needs an answer

| Let the big model think

| Let Jev decide

| Let your code execute


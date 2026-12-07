# How to Load This Package into Abacus.AI

## What's inside
- system_prompt.txt: paste into the chatbot's custom instructions / system prompt. Do NOT upload it as a document.
- 01-10 .md files: the knowledge base. Each file is one self-contained topic so retrieval (RAG) finds the right chunk.
- qa_pairs.csv / qa_pairs.jsonl: 40 question-answer pairs. Upload the CSV as a knowledge document, or use the JSONL if you later fine-tune a model.

## Option A: ChatLLM (easiest)
1. Open ChatLLM -> create a new Project (or Custom Chatbot / AI Agent).
2. Paste the contents of system_prompt.txt into the project/custom instructions field.
3. Upload files 01-10 and qa_pairs.csv as project files / knowledge.
4. Test with: "Give me a market read for SPX today" or "What is the gamma flip?"

## Option B: Abacus Developer Platform (RAG Custom Chatbot)
1. Create a new project using the Custom Chatbot (ChatLLM) use case.
2. Create Dataset -> choose the "List of Documents" feature group type -> upload this whole folder as a .zip (remove system_prompt.txt and this README first if you want only knowledge files indexed).
3. Train the chatbot model on that document feature group.
4. In the model/deployment settings, paste system_prompt.txt into the behavior / system instructions.
5. Deploy and test.

## Keeping it current
- Dated facts (0DTE share, PDT rule, tool features) are stamped "Last researched: November 2026."
- The bot cannot know today's gamma levels, VIX or calendar from these files. Give it live data in your message, or enable web search / data connectors if your plan supports them.
- To update: edit the relevant .md file and re-upload it.

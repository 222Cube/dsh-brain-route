# Portable memory export prompt (any AI)

BR reads Markdown exports from `<workspace>/记忆/`. They do not have to come from DSH: paste one of the prompts below into whatever AI currently holds the user's conversation history. That AI can reformat its own history (or an existing export) into BR's readable format. The export is local; nothing is uploaded.

After the files exist, BR's first-run auto-bootstrap can turn them into that user's own coarse regions. The memory tree is optional. The receiving AI should **not** create `.brain-route/taxonomy.json` or `.memory-tree/topics.json`; BR and the user's own review decide those.

## 中文提示词（直接复制给对面的 AI）

```text
请把我们当前可访问的历史对话整理成一份“可移植记忆导出”，供 DeepSeek Harness 的 dsh-brain-route（BR）插件读取。先在聊天里问我：要导出哪些对话或时间范围？如果我说“全部”，再全部导出；不要擅自扩大到我没有指定的内容。

目标目录是当前工作区的 `记忆/`。如果你有本地文件写入能力，就把文件写进去；如果没有，就按“文件名 + 完整内容”的代码块输出给我保存。不要上传到任何网络位置，也不要改动无关文件。

格式要求：

1. 一个会话一个 UTF-8 Markdown 文件。文件名必须是 `YYYY-MM-DD_xxxxxxxx.md`：
   - 日期取该会话最早一条消息的本地日期；
   - `xxxxxxxx` 是 8 位小写十六进制、在目录内唯一。优先用会话 ID 的稳定哈希；没有哈希工具时用顺序编号（如 `00000001`），但不能重复。
2. 每个文件开头可以写 `# 会话 <标题>`。每条可见消息必须写成下面这样：

**说话人**（YYYY-MM-DD HH:MM:SS）

消息正文

---

3. 说话人这一行要用半角两星号 `**` 包住名字，后面用中文全角括号包住时间；时间用 24 小时制。不要用列表、表格、JSON 或脚本格式代替。
4. 保留原文的语言和内容，不要总结、改写、润色或编造。用户和助手的可见消息都要保留；工具结果、系统提示、内部指令、自动压缩检查点不要导出，除非我明确要求。
5. 有时间就照实写。没有精确时间时，用已知日期加按消息顺序的近似时间，并在文件开头加一行 `<!-- timestamps approximate -->`；完全不知道日期就先问我，不要编造日期。同一文件里的时间要按顺序。
6. 把敏感凭据（API key、密码、token、cookie、支付信息、证件号等）替换成 `[redacted]`；不要把密钥写进导出。
7. 对话很长或日期跨度很大时，按时间或主题拆成多个文件；不要在一个文件里混入多个无关会话。
8. 如果我已有完整导出文件，请把它转换成上面的格式，不要重新概括。
9. 完成后回报：创建了哪些文件、每个文件有多少条消息、哪些时间做了近似标记、哪些内容被删节或替换。

最后不要顺便生成 `.brain-route/taxonomy.json` 或 `.memory-tree/topics.json`：区域、细分和可选主题由 BR 和我自己审核决定。
```

## English prompt (paste into the other AI)

```text
Turn the conversation history you can access into a portable memory export for DeepSeek Harness's dsh-brain-route (BR) plugin. First ask me which conversations or date range to export. If I say "all", export all of it; do not silently expand beyond what I specified.

Target directory: `记忆/` in my workspace. If you can write local files, write the files there. If you cannot, output one code block per file with its filename and complete contents so I can save it. Do not upload anything to a network location or modify unrelated files.

Format rules:

1. One UTF-8 Markdown file per conversation. Filenames must match `YYYY-MM-DD_xxxxxxxx.md`:
   - the date is the local date of the conversation's earliest message;
   - `xxxxxxxx` is 8 lowercase hex digits, unique within the directory. Prefer a stable hash of the conversation ID; if you have no hash tool, use sequential IDs such as `00000001`, but never reuse one.
2. A file may start with `# 会话 <title>`. Write every visible message in exactly this form:

**Speaker**（YYYY-MM-DD HH:MM:SS）

message body

---

3. The speaker line uses two ASCII asterisks around the name, followed by full-width Chinese parentheses around the timestamp, in 24-hour time. Do not replace this with bullets, tables, JSON, or a script format.
4. Preserve the original language and text. Do not summarize, rewrite, polish, or invent. Keep both user and assistant visible messages. Exclude tool output, system prompts, hidden instructions, and automatic compaction checkpoints unless I explicitly ask to keep them.
5. Use real timestamps when known. If only the date is known, use that date with an approximate order-preserving time and add `<!-- timestamps approximate -->` at the top of the file. If the date is completely unknown, ask me first; do not fabricate it. Timestamps within a file must be ordered.
6. Replace sensitive credentials (API keys, passwords, tokens, cookies, payment details, identity numbers) with `[redacted]`. Do not write secrets into the export.
7. Split very long or date-spanning conversations into multiple files by date or topic. Do not mix unrelated conversations in one file.
8. If I already have a full export, convert that export into this format instead of re-summarizing it.
9. When finished, report which files you created, the message count in each, which timestamps are approximate, and anything you removed or redacted.

Finally, do not create `.brain-route/taxonomy.json` or `.memory-tree/topics.json` as a side effect. BR and my own review decide the regions, subtopics, and optional topics.
```

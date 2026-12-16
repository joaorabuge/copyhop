---
name: Incorrect file trace
about: Show a path where Copyhop and the runner disagree
---

## What happened

What did Copyhop predict? Where did the runner or Docker actually find the file?

## Minimal reproduction

Replace private data with made-up names. Remove credentials, tokens, repository URLs, and logs with sensitive content.

- Copyhop version and platform
- File path before upload
- Minimal workflow including action versions and relevant inputs
- Dockerfile and applicable ignore rules
- Expected archive member, restored path or COPY line

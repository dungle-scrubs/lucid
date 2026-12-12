# RFC 37 - Files on chat messages

Status: proposed

A reader who attaches a file and types a message should be able to send both. Today the browser stores bytes but refuses that send. A successful send means Lucid recorded the message and its references. Whether an agent opens a copy depends on its tools.

## Decision

1. Keep nonblank text required. Use the existing upload endpoint and record-local content-addressed storage. Add an optional ordered, nonempty files array to managed queue inputs and their transcript entries. Each item carries the upload's hash, byte count, name and contentType. Reuse AttachedFile without path. No bytes, thumbnails, temporary paths or synthetic annotation text enter the input. Deduplicate by hash in the draft. Different bytes with the same name remain separate. Validate shape, size and unique hashes, reject unrecognized fields, and verify the selected blobs before new acceptance. Bound serialized reference data separately from text.
2. Submit a file-bearing request as id plus chat containing text and files to the existing input endpoint. An old server that requires top-level text cannot silently accept the text alone. For plain text and annotations keep the existing request and log format. No migration. Use upgraded writers and readers together, since older agents do not understand file metadata. No downgrade support for dispatching new file-bearing records. Keep input text unchanged. Treat a file-bearing chat message as chat, including when it quotes an example note, and never infer extra files from its text.
3. Compare mode, text and canonical ordered references under the append lock in every receipt lookup. Return the original sequence on identical retry even after settings or blob availability changes. Conflict on changed content, including a text-only retry. Keep file inputs on managed delivery so a plain text source cannot claim them. Preserve files through log replay, transcript, context digest and browser history.
4. Share one reader of chat and annotation references between context offers and native preparation. Only user entries in the captured pending input and history contribute. Use existing private per-offer copies for text and binary content. Identify a chat file by input ID, metadata and current path in the manifest, without a fictitious note index. Keep annotation semantics. Hold preparation if a chat file is missing or damaged, or if native transport lacks verified local file access. Do not enable new capabilities for installed native integrations without live acceptance. The managed and native preparation tests use real files with fake transports.
5. Persist the exact request in the existing tab-local recovery slot before sending. Block submission during upload or unresolved upload errors. Disable file changes during submission and recovery. Recover text and files after refusal. An unknown result can retry only that request. On acceptance release only the submitted draft. Show filenames on the saved message and in recovery. Preserve the close warning and document note workflow.

## Alternatives and checks

Encoding files as text would change user words and could mistake quoted examples for attachments. A second store would duplicate blob ownership and cleanup. Reuse the managed input, context offer and transport checks.

Exercise HTTP upload and acceptance, repeated and conflicting requests across reopen, missing content before and after acceptance, two namesakes, duplicate picks, mixed history and pending inputs, both forms of preparation, message rendering, removal, refusal and lost-response recovery. Check old text and annotation records unchanged. Run the project suite and package checks before release.

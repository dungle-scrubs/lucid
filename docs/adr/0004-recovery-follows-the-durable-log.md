---
status: accepted
---

# Recovery follows the durable log

Delivery cursors advance after dispatch. Replay is at-least-once and input IDs
provide idempotence. A notification is only a hint to read durable work. There
is no second transient transport whose loss would strand an accepted input.
Append failure must roll back both durable bytes and the corresponding state.

For a chat message with files, the receipt covers the exact text and ordered
file references. Store them together in a versioned managed input. An older
reader must stop before dispatch because sending just the text changes the
request. Offers can recreate temporary copies from the recorded references.

Revisit only with an explicit durability model and crash tests that preserve
accepted inputs across process death.

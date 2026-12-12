# RFC 37 review

The first independent review rejected v1. A bound native listener cannot offer local files today and managed dispatch cannot bypass it. An older reader would accept an extra field on a v1 input and send text alone. The recovery reader also rejects new body keys, and retrying an old server's response could leave the tab blocked.

Revision 2 requires a refusal on unsupported sessions, a versioned managed payload and a versioned recovery body. It specifies receipt checks in both writers, limits, annotation separation, missing bytes and the old-server response.

Revision 2 passed the cross-family recheck. The old fold treats the entire record as unreadable, confirmed using the 0.8.1 reader. The old tab can only discard a v2 recovery body and may show no text. Use the upgraded reader to recover. Reserve twice the serialized JSON metadata bound for the second JSON encoding, since each existing character can at most double when quoting serialized JSON. Use comparisonMetadata(text).kind to distinguish comparison instructions.

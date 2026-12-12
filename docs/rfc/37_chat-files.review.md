# RFC 37 review

The first independent review rejected v1. A bound native listener cannot offer local files today and managed dispatch cannot bypass it. An older reader would accept an extra field on a v1 input and send text alone. The recovery reader also rejects new body keys, and retrying an old server's response could leave the tab blocked.

Revision 2 requires a refusal on unsupported sessions, a versioned managed payload and a versioned recovery body. It specifies receipt checks in both writers, limits, annotation separation, missing bytes and the old-server response.

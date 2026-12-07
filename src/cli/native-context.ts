import { readProcessOwner } from "../process-owner.js";
import { isWireId } from "../protocol/frames.js";
import type { RegistrationAuthority } from "../store/native-registration.js";
import { nativeRegistrationAuthority } from "../store/native-registration.js";
import { HEADLESS_NATIVE_ROLE, NATIVE_ROLE_ENV } from "./invocation.js";

export interface NativeCommandContext {
  readonly codexSessionId: string | undefined;
  readonly codexThreadId: string | undefined;
  readonly role: string | undefined;
  /** `CLAUDE_CODE_SESSION_ID`: names a failure note only (RFC 36), never authority. */
  readonly claudeSessionId?: string | undefined;
  /** `PI_SESSION_ID`: names a failure note only (RFC 36), never authority. */
  readonly piSessionId?: string | undefined;
}

// Codex core/src/exec_env.rs injects the current tool thread separately from its root session.
// Native parent/subagent acceptance confirms that only the parent has both IDs equal.
export function nativeCommandAuthority(
  context: NativeCommandContext = {
    codexSessionId: process.env.CODEX_SESSION_ID,
    codexThreadId: process.env.CODEX_THREAD_ID,
    role: process.env[NATIVE_ROLE_ENV],
    claudeSessionId: process.env.CLAUDE_CODE_SESSION_ID,
    piSessionId: process.env.PI_SESSION_ID,
  },
): RegistrationAuthority {
  // RFC 36: a parent-eligible caller names the one failure note it may read
  // on the refusal path. A Codex subagent's thread ID differs from its
  // session; Claude and Pi pass their session IDs to children, which is
  // acceptable because the note grants nothing. A wrong guess only means no
  // note matches.
  const session: RegistrationAuthority["callerSession"] =
    context.role !== undefined
      ? undefined
      : context.codexSessionId !== undefined &&
          context.codexSessionId === context.codexThreadId &&
          isWireId(context.codexSessionId)
        ? { interface: "codex-cli", nativeSessionId: context.codexSessionId }
        : context.claudeSessionId !== undefined && isWireId(context.claudeSessionId)
          ? { interface: "claude-cli", nativeSessionId: context.claudeSessionId }
          : context.piSessionId !== undefined && isWireId(context.piSessionId)
            ? { interface: "pi-cli", nativeSessionId: context.piSessionId }
            : undefined;
  return nativeRegistrationAuthority(
    (capture) => {
      if (context.role !== undefined)
        return context.role === HEADLESS_NATIVE_ROLE ? false : undefined;
      if (capture.interface !== "codex-cli" || capture.harness !== "codex") return undefined;
      if (!context.codexSessionId || !context.codexThreadId) return undefined;
      return (
        context.codexSessionId === capture.nativeSessionId &&
        context.codexThreadId === capture.nativeSessionId
      );
    },
    readProcessOwner,
    session,
  );
}

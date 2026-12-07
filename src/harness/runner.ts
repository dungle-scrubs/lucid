/**
 * HarnessRunner — the seam lucid drives a harness through.
 *
 * Before, lucid imported the normalizer's `openSession`, `streamTurn`,
 * `nodeRunnerDeps`, and its four descriptors directly out of that package's
 * `src/` tree. The normalizer's decision D-001 makes the `hcn` binary its only
 * supported surface, so those imports were unsupported and broke the moment
 * the neighbouring checkout moved.
 *
 * This interface is what lucid needs from a harness, in lucid's own terms.
 * One production implementation spawns `hcn` and decodes its NDJSON; one test
 * implementation replays recorded `hcn` output. Everything above the seam -
 * turn sequencing, the FIFO, credit, disposition timing - is unchanged and
 * stays lucid's.
 *
 * What it is NOT: it is not the protocol reducer, the durable store, or the
 * flock. It is the process boundary and nothing else.
 */

import { CompatibilityError } from "../protocol/compatibility.js";
import type { NativeInterface } from "../protocol/connection.js";
import type { HarnessName } from "../protocol/frames.js";
import type { ApprovalDecision } from "../protocol/native-approvals.js";
import type { InteractiveResult } from "../protocol/native-interactive.js";
import type { ProcessOwner } from "../protocol/process-owner.js";
import {
  type CompatibilityDiagnostic,
  diagnosticMessage,
  type HcnInstallation,
} from "./compatibility.js";
import type { HarnessEvent } from "./events.js";

export type { InteractiveResult } from "../protocol/native-interactive.js";
/** A harness as hcn names it. Validated by `src/cli/harness.ts`. */
export type { HarnessName };

/** The integration modes a capability query can ask about. */
export type HarnessMode = "headless-turn" | "headless-session" | "interactive";

/** What `hcn inspect --capabilities` answers. */
export interface CapabilityResult {
  readonly vision: boolean;
  readonly images: boolean;
  readonly streaming: string;
  readonly session: boolean;
  readonly source: "runtime-verified" | "curated" | "unknown";
  readonly confidence: "high" | "medium" | "none";
}

/** Descriptor facts, plus optional uncached results for this inspection request. */
export interface HarnessFacts {
  /** hcn declares an accounting mechanism. A count reports the selected
   * model and profile before it is usable. */
  readonly contextAccounting?: true;
  /** Native compaction admitted for headless turns. The native-session kind
   * requires preparation of history outside confirmed coverage. HCN owns
   * executable support; resume uses its runtime result. */
  readonly nativeContextManagement?: "auto-compaction" | "native-session-auto-compaction";
  readonly runtime?: {
    readonly executable: { readonly path: string | null };
    readonly resume: { readonly status: "supported" | "unknown"; readonly reason: string | null };
  };
  readonly binary?: string;
  readonly name: string;
  /** Whether the harness declares a persistent session mode. Decides which
   * headless profile `lucid run` uses - a runtime-verified capability, not a
   * guess (PLAN D-008). */
  readonly session: boolean;
  /** What a person may choose for model and effort (RFC-12), projected from
   * the dump's `vocabulary` and `turnOptions`. Absent when the dump carries
   * no vocabulary - the harness then has no lists to offer, and the page's
   * rule for that is the design's own: absent, not disabled. */
  readonly vocabulary?: HarnessVocabulary;
}

/** The choosing vocabulary hcn's descriptor dump reports for a harness
 * (RFC-12). One source: `hcn inspect <harness> --json`, projected here, so
 * lucid mirrors nothing about a harness's models. */
/** One installed provider/model pair (RFC-27): the unit the live list
 * carries, because one model id can exist under two providers. */
export interface HarnessModelPair {
  readonly provider: string;
  readonly model: string;
}
export interface HarnessVocabulary {
  /** `vocabulary.models`, aliases resolved: hcn's list is already the
   * canonical ids, and `vocabulary.aliases` maps pet names onto it, so the
   * list is served as it stands. */
  readonly aliases?: Readonly<Record<string, string>>;
  readonly models: readonly string[];
  /** Installed provider/model pairs, where hcn reports them (pi only
   * today). Served ahead of `models`; absent means the harness reports
   * no live list, never an empty installed population. */
  readonly installed?: readonly HarnessModelPair[];
  /** `vocabulary.efforts`, the harness's ladder in the dump's own order. */
  readonly efforts: readonly string[];
  /** `vocabulary.extensible`: the model list is open (pi registers models
   * at runtime), so an unlisted id is a valid choice, not a mistake. */
  readonly extensible: boolean;
  /** Whether the harness expresses a provider dimension at all - `turnOptions`
   * carrying `provider` (pi only today). No list exists for it: the value is
   * open and hcn validates it at spawn. Present only where expressible,
   * absent elsewhere - never false, which would read as "checked and
   * refused" where the truth is "no such dimension". */
  readonly provider?: true;
}

/**
 * What hcn answers a send with. Two outcomes, not three: hcn supervises one
 * process and answers before it opens the turn, so a send either started a
 * turn or was refused. It used to carry a third, `queued`, from when hcn held
 * a queue of its own; ADR 0007 removed the queue, and this followed it rather
 * than keeping a value nothing can produce.
 *
 * lucid's own protocol disposition is a different type and still has three
 * states - see `Disposition` in `src/protocol/frames.ts`. That one describes
 * what lucid did with an input, which includes queueing it itself.
 */
export type Disposition = "started" | "rejected";

export interface SendResult {
  readonly disposition: Disposition;
  /** Only an explicit hcn refusal proves that the prompt was not delivered. */
  readonly rejectionEvidence?: "harness-refusal";
  readonly reason?: string;
}

/** One turn's events, tagged with the input that opened it. The tag comes
 * from hcn's `turn` event, so lucid never shadows the delivery order with a
 * queue of its own. */
export interface HarnessTurn extends AsyncIterable<HarnessEvent> {
  readonly turnId: string;
  readonly inputId?: string;
}

/** How a session ended. */
export interface SessionClosed {
  readonly exitCode: number | null;
  readonly cause: string;
}

export interface SessionHandle {
  readonly turns: AsyncIterable<HarnessTurn>;
  /** Deliver text as the next turn. `id` is lucid's, echoed back on the turn
   * that consumes it. Async because the answer crosses a pipe. */
  send(id: string, text: string): Promise<SendResult>;
  /** Answer a question the harness asked. hcn composes the preamble. */
  answer(id: string, text: string): Promise<SendResult>;
  close(): Promise<SessionClosed>;
}

export interface OpenSessionOptions {
  readonly signal?: AbortSignal;
  readonly harness: HarnessName;
  /** The id this session will be KNOWN BY. Names a session; does not
   * continue one. */
  readonly sessionId: string;
  /** The id of a session to CONTINUE. Distinct from sessionId on purpose:
   * conflating them is what hcn issue #86 reported, where passing an
   * existing id re-entered the id and not the conversation. hcn refuses an
   * unknown id before spawn. */
  readonly resume?: string;
  readonly model?: string;
  readonly provider?: string;
  /** RFC-12: routing through `hcn session --effort` (hcn >= 0.6.0),
   * validated per harness/model the same way `hcn run --effort` is. */
  readonly effort?: string;
  readonly cwd?: string;
  /** Per-turn inactivity budget in seconds. 0 or absent means no limit. */
  readonly stallSeconds?: number;
}

export interface NativeApprovalChannel {
  alive(): boolean;
  answer(decision: ApprovalDecision): void;
  cancel(): void;
}

export interface NativeApprovalEvents {
  closed(): void;
  event(event: HarnessEvent): void;
}

export interface NativeContinuationTarget {
  readonly cwd: string;
  readonly harness: HarnessName;
  readonly resume: string;
  readonly signal?: AbortSignal;
}

export type NativeContinuationSettings =
  | {
      /** hcn-owned transport (RFC 35): Codex's approval channel, or an
       * ordinary fingerprinted resume. */
      readonly continuation: "native-approvals" | "resume";
      readonly effort: string;
      readonly fingerprint: string;
      readonly model: string;
      readonly provider: string;
      readonly status: "available";
    }
  | { readonly reason: string; readonly status: "unavailable" };

export interface StreamTurnOptions {
  readonly nativeApprovals?: {
    readonly connect: (channel: NativeApprovalChannel) => NativeApprovalEvents;
    /** Invoke synchronously while the caller holds native admission ordering. */
    readonly dispatch?: (invoke: () => undefined) => undefined;
    readonly fingerprint: string;
  };
  /** hcn-enforced wall-clock bound in seconds. Isolated jobs default to 60. */
  readonly timeoutSeconds?: number;
  readonly signal?: AbortSignal;
  readonly isolation?: "tool-free";
  readonly harness: HarnessName;
  readonly prompt: string;
  readonly resume?: string;
  readonly model?: string;
  /** RFC-12: routing through `hcn run --provider` (pi only; hcn refuses
   * the flag for a harness that cannot express the dimension). */
  readonly provider?: string;
  /** RFC-12: routing through `hcn run --effort`. The session path carries
   * the dimension too, since hcn 0.6.0 grew `hcn session --effort`. */
  readonly effort?: string;
  readonly cwd?: string;
  readonly turnId: string;
  /** Native inputs for one turn (RFC 28, RFC 35): `env` reaches the harness
   * through the hcn process environment, never argv; `extensions` render as
   * hcn `--extension`; `settingsFingerprint` requires hcn to re-verify the
   * saved native settings and resume with them (with `--cwd`). */
  readonly native?: NativeTurnOptions;
}

export interface NativeTurnOptions {
  readonly env: Readonly<Record<string, string>>;
  readonly extensions: readonly string[];
  readonly settingsFingerprint?: string;
}

export interface HarnessRunner {
  openInteractive?(options: OpenInteractiveOptions): InteractiveHandle;
  /** Passive, uncached HCN evidence. Unknown permission authority stays unavailable.
   * HCN revalidates and restores the fingerprint before submitting a native turn. */
  inspectNativeContinuation?(target: NativeContinuationTarget): Promise<NativeContinuationSettings>;
  readonly installation?: HcnInstallation;
  readonly reportCompatibility?: (diagnostic: CompatibilityDiagnostic) => void;
  /** Count the complete prepared request through hcn, including recalled
   * native history. An unavailable result never authorizes dispatch. */
  countContext(opts: ContextCountOptions): Promise<ContextCount>;
  /** `hcn session <h> --json`. Throws HarnessRefusal when hcn refuses before
   * spawning, HarnessSpawnError when the binary will not start. */
  openSession(opts: OpenSessionOptions): Promise<SessionHandle>;
  /** `hcn run <h> --json`. HCN refusals arrive as failure/done events.
   * Local admission and transport failures can throw; iteration owns cleanup. */
  streamTurn(opts: StreamTurnOptions): AsyncIterable<HarnessEvent>;
  /** `hcn inspect <h> --models --json`, projected to installed pairs.
   * Absent where the harness reports no live list. Optional so a runner
   * predating the mode still satisfies the seam; callers degrade to the
   * curated list. */
  listModels?(harness: HarnessName): Promise<readonly HarnessModelPair[]>;
  /** `hcn inspect <h> --json`, projected to what lucid reads. No spawn. */
  inspect(
    harness: HarnessName,
    choice?: {
      readonly diagnosticOrigin?: CompatibilityDiagnostic["origin"];
      readonly signal?: AbortSignal;
      readonly model?: string;
      readonly effort?: string;
      readonly provider?: string;
      readonly isolation?: "tool-free";
      readonly runtime?: {
        readonly cwd: string;
        readonly profile: "headless-turn" | "headless-session";
        readonly resume?: string;
      };
    },
  ): Promise<HarnessFacts>;
  /** `hcn inspect <h> --capabilities`. No spawn. */
  capabilities(harness: HarnessName, model: string, mode: HarnessMode): Promise<CapabilityResult>;
}

export interface OpenInteractiveOptions {
  readonly cwd: string;
  readonly harness: HarnessName;
  readonly interface: NativeInterface;
  readonly launchId: string;
  readonly resume: string;
  readonly signal?: AbortSignal;
  readonly startupPrompt?: string;
  /** Invoke synchronously inside the caller's native admission transaction. */
  readonly dispatch?: (invoke: () => undefined) => undefined;
}

export type InteractiveControlRecord = {
  readonly v: 1;
  readonly operation: "interactive";
  readonly launchId: string;
} & (
  | { readonly kind: "ready" }
  | { readonly kind: "refused"; readonly evidence: "spawn-not-attempted"; readonly reason: string }
  | {
      readonly kind: "started";
      readonly sessionId: string;
      readonly cwd: string;
      readonly interface: NativeInterface;
      readonly owner: ProcessOwner;
    }
  | { readonly kind: "closed"; readonly cleanupComplete: boolean; readonly exitCode: number | null }
);

export interface InteractiveHandle {
  /** Single-use stream. Terminal evidence is final only after settled confirms drainage. */
  readonly control: AsyncIterable<InteractiveControlRecord>;
  readonly settled: Promise<InteractiveResult>;
  cancel(): void;
}

export interface ContextCountOptions extends Omit<StreamTurnOptions, "turnId" | "nativeApprovals"> {
  readonly profile: "headless-turn" | "headless-session";
}

export type ContextCountFailure =
  | "accounting-refused"
  | "invalid-accounting-response"
  | "unknown-accounting-failure"
  | "model-divergence"
  | "response-limit"
  | "auth"
  | "limit"
  | "native-exit"
  | "unverified-adapter"
  | "unsupported-adapter"
  | "transport-limit"
  | "transport"
  | "protocol"
  | "timeout"
  | "cancelled"
  | "cleanup"
  | "not-configured";

export type ContextCount =
  | {
      readonly executable: { readonly path: string };
      readonly inputLimitTokens: number;
      readonly method: "native-context-estimate";
      readonly model: string;
      readonly status: "available";
      readonly totalTokens: number;
    }
  | {
      readonly issue?: string;
      readonly reason: ContextCountFailure;
      readonly status: "unavailable";
      /** Present when HCN itself could not start. */
      readonly diagnostic?: CompatibilityDiagnostic;
    };

/** hcn refused the invocation itself (exit 2). Not retryable by re-running:
 * the options or the harness have to change. */
export class HarnessRefusal extends CompatibilityError {
  constructor(
    readonly issue: string,
    message: string,
    readonly supported?: readonly string[],
    diagnostic?: CompatibilityDiagnostic,
  ) {
    super(message, diagnostic);
    this.name = "HarnessRefusal";
  }
}

/** The hcn binary itself could not be started. */
export class HarnessSpawnError extends CompatibilityError {
  constructor(cause: unknown, diagnostic?: CompatibilityDiagnostic) {
    super(
      diagnostic
        ? diagnosticMessage(diagnostic)
        : `could not spawn hcn: ${cause instanceof Error ? cause.message : String(cause)}`,
      diagnostic,
    );
    this.name = "HarnessSpawnError";
  }
}

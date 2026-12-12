import { dirname } from "node:path";
import { shellCommand } from "../cli/invocation.js";
import {
  diagnosticMessage,
  failureDiagnostic,
  selectionProblem,
} from "../harness/compatibility.js";
import { type PiVerification, preparePiVerification } from "../harness/pi-verification.js";
import type { HarnessFacts, HarnessRunner } from "../harness/runner.js";
import { composeAnnotationPrompt } from "../protocol/annotations.js";
import { composeArtifactPrompt } from "../protocol/artifacts.js";
import { comparisonMetadata } from "../protocol/comparison-note.js";
import { confirmedContextThrough } from "../protocol/context-coverage.js";
import type { ExecutionDriver, ExecutionHold, NativeIntent } from "../protocol/execution.js";
import type { ProtocolIssue } from "../protocol/frames.js";
import { HubError } from "../protocol/hub-errors.js";
import { creationOrigin, originReference } from "../protocol/publication-origin.js";
import type { ChannelState } from "../protocol/reducer.js";
import type { OfferedContext } from "../store/context-offer.js";
import { offerProjectedContext, renderAttachmentReferences } from "../store/context-offer.js";
import {
  ContextPreparationError,
  renderConversationContext,
} from "../store/conversation-context.js";
import type { ConversationHost } from "../store/conversation-host.js";
import { nativeFolderIssue } from "../store/conversation-host.js";
import { preferenceState } from "../store/driver-preference.js";
import {
  managedCandidates,
  managedPrerequisite,
  nativeInputCandidates,
} from "../store/managed-readiness.js";
import { readRecordMetadata } from "../store/record-identity.js";
import { locationProjection } from "../store/settings.js";
import { type ComparisonHold, createComparisonDelivery } from "./comparison-delivery.js";
import type { PreparedContext } from "./context-preparation.js";
import { createContextPreparer } from "./context-preparation.js";
import type { HeadlessDeps } from "./host.js";

type PrepareInput = Parameters<NonNullable<HeadlessDeps["prepareTurn"]>>[0];
type ManagedPrepared =
  | { readonly kind: "held"; readonly issue?: ProtocolIssue }
  | (Omit<PreparedContext, "accounting"> & {
      readonly accounting: PreparedContext["accounting"] | null;
      readonly kind: "ready";
      readonly native: NativeIntent;
      readonly nativeFingerprint?: string;
      readonly nativeContinuation?: "native-approvals" | "resume";
      /** RFC 28: a resume of a bound Pi session carries its verification. */
      readonly piVerification?: PiVerification;
    });
interface ManagedPreparationDeps {
  readonly cwd: string;
  readonly driver: ExecutionDriver;
  readonly host: ConversationHost;
  readonly runner: HarnessRunner;
  readonly offerContext?: typeof offerProjectedContext;
}
export interface ManagedPreparation {
  close(): void;
  offeredPath(turnId: string): string | undefined;
  readonly prepare: (input: PrepareInput) => Promise<ManagedPrepared>;
  release(turnId: string): void;
}

/** The working driver owns this scope until its native process has settled.
 * Preparation creates no task process and derives no execution authority. */
export function createManagedPreparation(deps: ManagedPreparationDeps): ManagedPreparation {
  const { cwd, host, runner } = deps;
  const prepareContext = createContextPreparer(runner);
  const workingFolderAvailable = (): boolean => {
    const location = locationProjection(readRecordMetadata(host.dir));
    if (location.status !== "available") return false;
    const binding = host.state().connection?.binding;
    return binding
      ? binding.workingDirectory === cwd && nativeFolderIssue(host.dir, binding) === undefined
      : location.workingDirectory === cwd;
  };
  const offers = new Map<string, Pick<OfferedContext, "path" | "close">>();
  const preparing = new Map<string, AbortController>();
  let closed = false;
  const scope = new AbortController();
  const release = (turnId: string): void => {
    preparing.get(turnId)?.abort();
    try {
      offers.get(turnId)?.close();
      offers.delete(turnId);
    } catch {
      process.emitWarning("An offered context copy could not be removed; cleanup will retry", {
        code: "LUCID_CONTEXT_CLEANUP",
      });
    }
  };
  const prepare: ManagedPreparation["prepare"] = async (request) => {
    let driver = deps.driver;
    if (preparing.has(request.turnId) || offers.has(request.turnId))
      return { kind: "held", issue: "execution-ineligible" };
    const reservation = new AbortController();
    const input = {
      ...request,
      signal: AbortSignal.any([request.signal, scope.signal, reservation.signal]),
    };
    if (closed || input.signal.aborted) return { kind: "held" };
    preparing.set(input.turnId, reservation);
    let offered: ReturnType<typeof offerProjectedContext> | undefined;
    const hold = (
      code: ExecutionHold["code"],
      reason: string,
      actions?: readonly string[],
      compatibility?: import("../protocol/compatibility.js").CompatibilityDiagnostic,
    ): ManagedPrepared => {
      const result = host.writeExecution({
        kind: "held",
        inputId: input.inputId,
        attempt: host.state().executions[input.inputId]?.attempt ?? 0,
        hold: {
          code,
          reason: reason.slice(0, 4096),
          ...(compatibility ? { compatibility } : {}),
          prerequisite: managedPrerequisite(host.dir, host.state(), code),
          ...(code === "E-COMP-07" && comparisonMetadata(input.text).kind === "comparison"
            ? (() => {
                const metadata = comparisonMetadata(input.text);
                if (metadata.kind !== "comparison") return {};
                return {
                  comparison: {
                    artifactId: metadata.batch.artifactId,
                    failedHead:
                      host.artifactHeads().get(metadata.batch.artifactId) ??
                      metadata.batch.comparison.reviewedVersion,
                    explicitEpoch: Math.max(0, ...Object.values(host.state().explicitAttachments)),
                  },
                };
              })()
            : {}),
          actions:
            actions ??
            (code === "E-HUB-04"
              ? ["choose-folder"]
              : code === "E-HUB-03"
                ? ["change-settings"]
                : ["retry"]),
        },
      });
      return result.verdict === "accepted"
        ? { kind: "held" }
        : { kind: "held", issue: result.issue };
    };
    try {
      const nativeFor = (state: ChannelState): NativeIntent => {
        if (state.connection)
          return { kind: "resume", sessionId: state.connection.binding.nativeSessionId };
        const execution = state.executions[input.inputId];
        const authorization =
          execution?.kind === "held" ? execution.authorization : execution?.kind;
        return authorization === "fresh-authorized" ? { kind: "fresh" } : input.native;
      };
      const candidates = (state: ChannelState): readonly string[] =>
        state.connection
          ? nativeInputCandidates(host.dir, state, host.artifactHeads())
          : managedCandidates(host.dir, state, host.artifactHeads());
      const before = host.state();
      if (!candidates(before).includes(input.inputId)) return { kind: "held" };
      let captured: ReturnType<ConversationHost["captureDispatch"]>;
      try {
        captured = host.captureDispatch(input.inputId, (state) => {
          const native = nativeFor(state);
          return native.kind === "resume"
            ? confirmedContextThrough(state, driver.harness, native.sessionId)
            : 0;
        });
      } catch (cause) {
        if (comparisonMetadata(input.text).kind !== "none")
          return hold(
            "E-COMP-07",
            "Current document unavailable: the record is busy or unreadable. Save a newer readable version, or repair it and explicitly attach again.",
            ["save-newer-version", "attach-session"],
          );
        throw cause;
      }
      let comparisonHold: ComparisonHold | undefined;
      const comparison = createComparisonDelivery({
        capable: true,
        snapshot: (id) => {
          const artifact = captured.artifacts.find((item) => item.artifactId === id) ?? null;
          return { artifact, head: artifact?.version ?? null };
        },
        head: (id) => captured.artifacts.find((item) => item.artifactId === id)?.version,
        documentLimit: Number.POSITIVE_INFINITY,
        promptLimit: Number.POSITIVE_INFINITY,
        hold: (event) => {
          comparisonHold = event;
        },
      }).prepare(input.inputId, input.text);
      if (comparison.kind === "held" && comparisonHold) {
        const result = host.writeExecution({
          kind: "held",
          inputId: input.inputId,
          attempt: before.executions[input.inputId]?.attempt ?? 0,
          hold: {
            code: "E-COMP-07",
            reason: comparisonHold.message,
            prerequisite: "comparison-content",
            actions: ["save-newer-version", "attach-session"],
            comparison: {
              artifactId: comparisonHold.artifactId,
              failedHead: comparisonHold.failedHead,
              explicitEpoch: Math.max(0, ...Object.values(before.explicitAttachments)),
            },
          },
        });
        return result.verdict === "accepted"
          ? { kind: "held" }
          : { kind: "held", issue: result.issue };
      }
      const state = captured.state;
      const execution = state.executions[input.inputId];
      if (!candidates(state).includes(input.inputId)) return { kind: "held" };
      if (!execution || execution.kind === "attempt-started" || execution.kind === "attempt-ended")
        return { kind: "held" };
      if (
        Object.values(state.executions).some(
          (other) =>
            other.kind === "attempt-started" ||
            (other.kind === "attempt-ended" && other.outcome.kind === "uncertain"),
        )
      )
        return { kind: "held" };
      const authorization = execution.kind === "held" ? execution.authorization : execution.kind;
      const native = nativeFor(state);
      if (!workingFolderAvailable())
        throw new HubError("Choose an available working folder before continuing.", "E-HUB-04");
      const resume = native.kind === "resume" ? native.sessionId : undefined;
      let facts: HarnessFacts;
      let nativeFingerprint: string | undefined;
      let nativeContinuation: "native-approvals" | "resume" | undefined;
      if (state.connection) {
        const binding = state.connection.binding;
        if (
          binding.harness !== driver.harness ||
          binding.workingDirectory !== cwd ||
          driver.profile !== "headless-turn" ||
          input.profile !== "headless-turn"
        )
          throw new HubError(
            "Continue with the bound native session and its exact working folder.",
            "E-HUB-03",
          );
        const settings = await runner.inspectNativeContinuation?.({
          cwd,
          harness: binding.harness,
          resume: binding.nativeSessionId,
          signal: input.signal,
        });
        if (settings?.status !== "available")
          throw new HubError(
            `Native continuation settings are unavailable (${settings?.reason ?? "operation-unavailable"}). Feedback remains saved.`,
            "E-HUB-03",
            409,
            ["retry"],
          );
        driver = {
          harness: binding.harness,
          profile: "headless-turn",
          model: settings.model,
          effort: settings.effort,
          provider: settings.provider,
        };
        nativeFingerprint = settings.fingerprint;
        nativeContinuation = settings.continuation;
        facts = await runner.inspect(binding.harness);
      } else {
        const saved = preferenceState(host.dir).preference;
        if (
          !saved ||
          saved.harness !== driver.harness ||
          saved.model !== driver.model ||
          saved.effort !== driver.effort ||
          saved.provider !== driver.provider ||
          saved.profile !== driver.profile ||
          input.profile !== driver.profile
        )
          throw new HubError(
            "The saved driver differs from this worker. Reconcile the selected settings.",
            "E-HUB-03",
          );
        const identity = host.state().nativeSessions[driver.harness];
        const latest = host.state().harnessSessions[driver.harness];
        if (
          native.kind === "resume"
            ? !identity?.current ||
              identity.sessionId !== native.sessionId ||
              latest !== native.sessionId
            : latest !== undefined && authorization !== "fresh-authorized"
        )
          throw new HubError(
            "The requested native session is unverified or changed. Keep this input pending.",
            "E-HUB-03",
            409,
            ["continue-fresh", "change-settings"],
          );
        facts = await runner
          .inspect(driver.harness, {
            diagnosticOrigin: "execution-check",
            signal: input.signal,
            model: driver.model,
            effort: driver.effort,
            provider: driver.provider,
            runtime: { cwd, profile: driver.profile, resume },
          })
          .catch((error) => {
            const diagnostic =
              failureDiagnostic(error) ??
              selectionProblem(
                driver,
                runner.installation,
                "inspection-unavailable",
                undefined,
                "execution-check",
              );
            throw new HubError(
              diagnosticMessage(diagnostic),
              "E-HUB-03",
              400,
              ["Review settings"],
              diagnostic,
            );
          });
        if (resume !== undefined && facts.runtime?.resume.status !== "supported")
          throw new HubError(
            "Native resume compatibility is unverified for this selection.",
            "E-HUB-03",
            409,
            ["continue-fresh", "change-settings"],
          );
      }
      if (closed || input.signal.aborted) return { kind: "held" };
      offered = (deps.offerContext ?? offerProjectedContext)(host.dir, captured.context);
      const reference = [
        ...(authorization === "fresh-authorized" &&
        execution.previous &&
        execution.previous.outcome.kind !== "pre-start-failed"
          ? [
              "This fresh attempt continues the original input after an interrupted attempt. Partial workspace effects may already exist. Inspect the current workspace state before continuing the original request; do not assume that earlier work was undone.",
            ]
          : []),
        ...(native.kind === "resume"
          ? []
          : [originReference(creationOrigin(readRecordMetadata(host.dir)))].filter(
              (line): line is string => line !== null,
            )),
        `Read the complete quoted source with lucid context ${shellCommand([offered.path])} --offset 0 --bytes 65536 --json. Follow nextOffset to read later slices.`,
        renderAttachmentReferences(offered.attachments),
      ].join("\n\n");
      const render = (context: typeof captured.context): string =>
        composeArtifactPrompt(
          renderConversationContext(
            {
              ...context,
              pending: {
                ...context.pending,
                text:
                  comparison.kind === "ready"
                    ? comparison.contextPrompt
                    : context.pending.files
                      ? context.pending.text
                      : composeAnnotationPrompt(context.pending.text),
              },
            },
            reference,
          ),
          driver.profile,
        );
      const result =
        driver.profile === "headless-turn" &&
        (facts.nativeContextManagement === "auto-compaction" ||
          (facts.nativeContextManagement === "native-session-auto-compaction" &&
            captured.context.history.length === 0))
          ? { accounting: null, prompt: render(captured.context), summary: null }
          : await prepareContext({
              context: captured.context,
              render,
              route: { ...driver, cwd, resume, signal: input.signal },
            });
      if (closed || input.signal.aborted) return { kind: "held" };
      if (!workingFolderAvailable())
        throw new HubError("Choose an available working folder before continuing.", "E-HUB-04");
      const started = host.writePreparedExecution(
        {
          kind: "attempt-started",
          inputId: input.inputId,
          attempt: execution.attempt + 1,
          epoch: captured.epoch,
          turnId: input.turnId,
          driver,
          native,
          context: {
            digest: captured.context.digest,
            from: captured.context.from,
            through: captured.context.through,
          },
        },
        captured.stamp,
      );
      if (started.verdict !== "accepted") {
        if (started.issue === "execution-stale")
          return hold(
            "E-HUB-06",
            "The prepared context or its prerequisites changed. Recheck them before dispatch.",
          );
        return { kind: "held", issue: started.issue };
      }
      let piVerification: PiVerification | undefined;
      let unavailable: string | undefined;
      const bound = host.state().connection;
      if (bound?.binding.interface === "pi-cli" && native.kind === "resume") {
        const launch = Object.values(bound.launches).find(
          (pending) => pending.launch.execution?.turnId === input.turnId,
        );
        try {
          if (!launch) throw new Error("The native launch is not recorded.");
          piVerification = preparePiVerification({
            root: dirname(host.dir),
            recordDir: host.dir,
            launchId: launch.launch.id,
            sessionId: native.sessionId,
            workingDirectory: bound.binding.workingDirectory,
          });
        } catch (cause) {
          unavailable = `Lucid could not prepare its Pi extension (native-extension-unavailable): ${
            cause instanceof Error ? cause.message : String(cause)
          }`;
        }
      }
      if (closed || input.signal.aborted || unavailable !== undefined) {
        const ended = host.writeExecution({
          kind: "attempt-ended",
          inputId: input.inputId,
          attempt: execution.attempt + 1,
          turnId: input.turnId,
          outcome: {
            kind: "pre-start-failed",
            failure: {
              code: "E-HUB-07",
              evidence: "dispatch-not-called",
              reason: (unavailable ?? "Preparation was cancelled before task dispatch.").slice(
                0,
                4096,
              ),
            },
          },
        });
        if (ended.verdict !== "accepted") return { kind: "held", issue: ended.issue };
        // No process started, so the launch settles here; the source never
        // owns this turn and its cleanup cannot settle it.
        if (host.state().connection) {
          const settled = host.recordNativeExecution({ kind: "settled", turnId: input.turnId });
          if (settled.verdict === "refused") return { kind: "held", issue: settled.issue };
        }
        return { kind: "held" };
      }
      offers.set(input.turnId, { path: offered.path, close: offered.close });
      offered = undefined;
      return {
        ...result,
        kind: "ready",
        native,
        ...(nativeFingerprint === undefined ? {} : { nativeFingerprint }),
        ...(nativeContinuation === undefined ? {} : { nativeContinuation }),
        ...(piVerification === undefined ? {} : { piVerification }),
      };
    } catch (cause) {
      if (input.signal.aborted || closed) return { kind: "held" };
      if (cause instanceof HubError && (cause.code === "E-HUB-03" || cause.code === "E-HUB-04")) {
        return hold(
          cause.code,
          cause.message,
          cause.actions.some(
            (action) =>
              action === "continue-fresh" || action === "retry" || action === "change-settings",
          )
            ? cause.actions
            : undefined,
          cause.diagnostic,
        );
      }
      if (cause instanceof ContextPreparationError) {
        return comparisonMetadata(input.text).kind === "comparison"
          ? hold("E-COMP-07", cause.message, ["save-newer-version", "attach-session"])
          : hold("E-HUB-06", cause.message);
      }
      throw cause;
    } finally {
      if (offered) {
        offers.set(input.turnId, { path: offered.path, close: offered.close });
        release(input.turnId);
      }
      preparing.delete(input.turnId);
    }
  };
  return {
    prepare,
    release,
    offeredPath: (turnId) => offers.get(turnId)?.path,
    close: () => {
      closed = true;
      scope.abort();
      for (const turnId of offers.keys()) release(turnId);
    },
  };
}

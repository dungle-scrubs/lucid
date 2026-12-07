import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventKind } from "../protocol/events.js";
import { parseApprovalDecision } from "../protocol/native-approval-codec.js";
import { diagnosticMessage, launchFailure } from "./compatibility.js";
import type { HarnessEvent } from "./events.js";
import { decodeHarnessLine } from "./events.js";
import type { HarnessDeps, HcnProcess } from "./process.js";
import { flag, lines, terminateHcn } from "./process.js";
import type { NativeApprovalEvents, StreamTurnOptions } from "./runner.js";
import { HarnessRefusal, HarnessSpawnError } from "./runner.js";

class ApprovalChannelError extends Error {
  readonly code = "approval-channel-lost";
}

/** One owned HCN process; native RPCs and permission interpretation remain inside HCN. */
export function nativeApprovalStream(
  deps: HarnessDeps,
  opts: StreamTurnOptions,
  project: (event: HarnessEvent) => HarnessEvent,
): AsyncIterable<HarnessEvent> {
  const approval = opts.nativeApprovals;
  if (
    !approval ||
    !opts.resume ||
    !opts.cwd ||
    opts.model !== undefined ||
    opts.effort !== undefined ||
    opts.provider !== undefined ||
    opts.isolation !== undefined
  )
    throw new HarnessRefusal(
      "invalid-native-approval-turn",
      "Native approval continuation requires its saved session, folder and fingerprint without setting overrides.",
    );
  const { cwd, resume } = opts;
  let started = false;
  return {
    async *[Symbol.asyncIterator]() {
      if (started)
        throw new HarnessRefusal(
          "native-turn-already-started",
          "This native turn already started.",
        );
      started = true;
      const dir = mkdtempSync(join(tmpdir(), "lucid-native-prompt-"));
      const path = join(dir, "prompt.txt");
      let proc: HcnProcess | undefined;
      let receiver: NativeApprovalEvents | undefined;
      let live = false;
      let cancelled = false;
      // Set only when Lucid chose to stop the turn, so a failed answer write
      // (a symptom of HCN dying) cannot hide a launch failure.
      let stoppedByLucid = false;
      let drained = false;
      let termination: Promise<void> | undefined;
      const terminate = (): void => {
        cancelled = true;
        live = false;
        const child = proc;
        if (!child) return;
        termination ??= (async () => {
          const grace = deps.refusalGraceMs ?? 12_000;
          await terminateHcn(child, grace);
          // An escalation deadline is not process-exit evidence. Keep the
          // owning source and its executor lease until this process is reaped.
          await child.exited;
          child.disposeOutput();
        })();
      };
      const stop = (): void => {
        stoppedByLucid = true;
        terminate();
      };
      try {
        if (opts.signal?.aborted) throw new HarnessRefusal("aborted", "The turn was canceled");
        writeFileSync(path, opts.prompt, { encoding: "utf8", flag: "wx", mode: 0o600 });
        receiver = approval.connect({
          alive: () => live && !opts.signal?.aborted,
          cancel: stop,
          answer: (decision) => {
            const parsed = parseApprovalDecision(decision);
            const child = proc;
            if (!child || !live || opts.signal?.aborted || !parsed)
              throw new ApprovalChannelError("The native answer channel is unavailable.");
            try {
              child.write(`${JSON.stringify({ ...parsed, op: "approval", v: 1 })}\n`);
            } catch (cause) {
              terminate();
              throw new ApprovalChannelError("Native answer submission failed.", { cause });
            }
          },
        });
        if (cancelled || opts.signal?.aborted)
          throw new HarnessRefusal("aborted", "The turn was canceled before process creation");
        let invoked = false;
        const invoke = (): undefined => {
          if (cancelled || opts.signal?.aborted)
            throw new HarnessRefusal("aborted", "The turn was canceled before process creation");
          if (invoked)
            throw new HarnessRefusal(
              "native-turn-already-started",
              "This native turn already started.",
            );
          invoked = true;
          proc = deps.spawn(
            [
              deps.bin,
              "run",
              opts.harness,
              "--json",
              "--native-approvals",
              "--resume",
              resume,
              "--cwd",
              cwd,
              "--native-settings-fingerprint",
              approval.fingerprint,
              ...flag(
                "--timeout",
                opts.timeoutSeconds === undefined ? undefined : String(opts.timeoutSeconds),
              ),
              "--prompt-file",
              path,
            ],
            { cwd },
          );
        };
        if (approval.dispatch) approval.dispatch(invoke);
        else invoke();
        const child = proc;
        if (!child)
          throw new HarnessRefusal(
            "native-dispatch-not-called",
            "Native process creation was not admitted.",
          );
        live = true;
        deps.log?.({ event: "hcn_run", harness: opts.harness, turnId: opts.turnId });
        opts.signal?.addEventListener("abort", stop, { once: true });
        if (opts.signal?.aborted) stop();
        void child.inputError?.then(terminate);
        void child.exited.then(
          () => {
            live = false;
          },
          () => {
            live = false;
          },
        );
        const stderr = (async () => {
          for await (const _chunk of child.stderr) {
          }
        })().catch(() => {});
        let wroteStdout = false;
        for await (const line of lines(child.stdout)) {
          if (line.trim() !== "") wroteStdout = true;
          const event = decodeHarnessLine(line);
          if (!event) continue;
          if (
            event.kind === EventKind.approvalRequest ||
            event.kind === EventKind.approvalDisposition ||
            event.kind === EventKind.approvalCleared
          )
            receiver.event(event);
          else yield project(event);
        }
        const code = await child.exited;
        await stderr;
        drained = true;
        if (!stoppedByLucid) {
          const diagnostic = await launchFailure(
            { spawnError: child.spawnError, wroteStdout, code },
            deps.installation,
            "execution-check",
            { harness: opts.harness },
          );
          if (diagnostic) throw new HarnessSpawnError(diagnosticMessage(diagnostic), diagnostic);
        }
      } finally {
        live = false;
        opts.signal?.removeEventListener("abort", stop);
        try {
          if (!drained) terminate();
          await termination;
        } finally {
          try {
            receiver?.closed();
          } finally {
            proc?.disposeOutput();
            rmSync(dir, { recursive: true, force: true });
          }
        }
      }
    },
  };
}

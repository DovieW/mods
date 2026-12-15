import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  connectAgent,
  type AccessDecision,
  type AccessRequest,
} from "../adapters/agent-access";

const actions = [
  ["read", "Read tabs, page content and settings"],
  ["tabs", "Focus, pin, mute and scroll tabs"],
  ["settings", "Change supported Browser Mods settings"],
] as const;

function AgentAccess({ windowId }: { windowId: number }) {
  const connection = useRef<AbortController | null>(null);
  const [pairing, setPairing] = useState<{ token: string; port: number }>();
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<{
    request: AccessRequest;
    answer: (decision?: AccessDecision) => void;
  }>();
  const [choice, setChoice] = useState<AccessDecision>({
    minutes: 10,
    mode: "scoped",
    actions: ["read"],
  });
  const [until, setUntil] = useState<number>();
  const [status, setStatus] = useState("");

  useEffect(() => {
    function stop() {
      connection.current?.abort();
    }
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, []);

  function start() {
    if (connection.current) return;
    const controller = new AbortController();
    connection.current = controller;
    setBusy(true);
    setStatus("");
    void connectAgent(
      windowId,
      {
        ready: (info) => {
          setPairing(info);
        },
        review: (request, answer) => {
          setReview(request && answer ? { request, answer } : undefined);
          if (request)
            setChoice({
              minutes: request.minutes,
              mode: "scoped",
              actions: request.actions,
            });
        },
        granted: (time) => {
          setUntil(time);
          setPairing(undefined);
          setStatus("");
        },
        closed: (error) => {
          connection.current = null;
          setPairing(undefined);
          setUntil(undefined);
          setBusy(false);
          setStatus(error ?? "Agent access ended.");
        },
      },
      controller.signal,
    ).catch((error: unknown) => {
      connection.current = null;
      setBusy(false);
      setStatus(
        error instanceof Error ? error.message : "Could not open agent access.",
      );
    });
  }

  return (
    <div className="agent-access">
      <h1>Agent access</h1>
      {status && <p role="status">{status}</p>}
      {!busy && (
        <>
          <p>
            Connect a local agent to this Chrome profile. You choose what it can
            do and for how long.
          </p>
          <button type="button" onClick={start}>
            Start pairing
          </button>
        </>
      )}
      {pairing && !review && (
        <>
          <p>
            Give this port and token to your local agent. Pairing expires in
            three minutes.
          </p>
          <p>
            Port <code>{pairing.port}</code>
          </p>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard
                .writeText(pairing.token)
                .then(() => {
                  setStatus("Pairing token copied.");
                })
                .catch(() => {
                  setStatus("Could not copy the pairing token.");
                });
            }}
          >
            Copy pairing token
          </button>
        </>
      )}
      {review && (
        <form
          className="agent-access"
          onSubmit={(event) => {
            event.preventDefault();
            if (choice.mode === "scoped" && !choice.actions.length) return;
            review.answer({
              ...choice,
              actions:
                choice.mode === "full"
                  ? actions.map(([id]) => id)
                  : choice.actions,
            });
          }}
        >
          <p>
            <strong>{review.request.agent}</strong> requests{" "}
            {review.request.mode === "full" ? "full" : "scoped"} access for{" "}
            {review.request.minutes} minutes.
          </p>
          <fieldset>
            <legend>Access</legend>
            <label>
              <input
                type="radio"
                name="access-mode"
                checked={choice.mode === "scoped"}
                onChange={() => {
                  setChoice({ ...choice, mode: "scoped" });
                }}
              />{" "}
              Scoped access · this tab
            </label>
            <p>{review.request.page}</p>
            <label>
              <input
                type="radio"
                name="access-mode"
                checked={choice.mode === "full"}
                onChange={() => {
                  setChoice({ ...choice, mode: "full" });
                }}
              />{" "}
              Full access (YOLO) · all regular tabs and supported settings
            </label>
          </fieldset>
          {choice.mode === "scoped" && (
            <fieldset>
              <legend>Allowed actions</legend>
              {actions
                .filter(([id]) => review.request.actions.includes(id))
                .map(([id, label]) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={choice.actions.includes(id)}
                      onChange={(event) => {
                        setChoice({
                          ...choice,
                          actions: event.currentTarget.checked
                            ? [...choice.actions, id]
                            : choice.actions.filter((action) => action !== id),
                        });
                      }}
                    />
                    {label}
                  </label>
                ))}
            </fieldset>
          )}
          <label>
            Minutes{" "}
            <input
              type="number"
              min={1}
              max={review.request.minutes}
              step={1}
              required
              value={Number.isNaN(choice.minutes) ? "" : choice.minutes}
              onChange={(event) => {
                setChoice({
                  ...choice,
                  minutes: event.currentTarget.valueAsNumber,
                });
              }}
            />
          </label>
          <footer>
            <button
              type="button"
              onClick={() => {
                review.answer();
              }}
            >
              Deny
            </button>
            <button
              type="submit"
              disabled={choice.mode === "scoped" && !choice.actions.length}
            >
              Approve access
            </button>
          </footer>
        </form>
      )}
      {until && (
        <p role="status">
          Access ends at {new Date(until).toLocaleTimeString()}. Closing this
          window revokes access.
        </p>
      )}
      {busy && (
        <button
          type="button"
          onClick={() => {
            connection.current?.abort();
          }}
        >
          {until ? "Revoke access" : "Cancel pairing"}
        </button>
      )}
    </div>
  );
}

export function mountAgentAccess(root: HTMLElement) {
  const value = new URLSearchParams(location.search).get("window");
  const windowId = Number(value);
  if (!value || !Number.isSafeInteger(windowId) || windowId < 0) {
    root.textContent = "Open Agent access from the Browser Mods Assistant.";
    return;
  }
  createRoot(root).render(<AgentAccess windowId={windowId} />);
}

import { useEffect, useState, useRef } from "react";
import * as port from "../adapters/library";
import { watchVisibility } from "../adapters/page";

export type Data = Awaited<ReturnType<typeof port.state>>;
export type Tabs = Awaited<ReturnType<typeof port.openTabs>>;
export type Run = (task: Promise<unknown>) => void;
export function useData(edit: boolean) {
  const [data, setData] = useState<Data>();
  const snapshot = useRef<Data | undefined>(undefined);
  const [error, setError] = useState("");
  const [tabs, setTabs] = useState<Tabs>(new Map());
  const [visible, setVisible] = useState(true);
  const fail = (error: unknown) => {
    setError(
      error instanceof Error
        ? error.message
        : "Could not access AI Chat History.",
    );
  };
  const warming = !visible && !data;
  useEffect(() => watchVisibility(setVisible), []);
  useEffect(() => {
    if (!visible && !warming) return;
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      const current = ++seq;
      void port.state(edit, snapshot.current).then((next) => {
        if (seq === current) {
          snapshot.current = next;
          setData(next);
        }
      }, fail);
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 32);
    };
    const stop = port.watch(() => snapshot.current?.id, schedule);
    if (edit) window.addEventListener("focus", schedule);
    refresh();
    return () => {
      seq++;
      clearTimeout(timer);
      stop();
      window.removeEventListener("focus", schedule);
    };
  }, [edit, visible, warming]);
  useEffect(() => {
    if (edit || !visible) return;
    let seq = 0;
    const refresh = () => {
      const n = ++seq;
      void port.openTabs().then((t) => {
        if (seq === n) setTabs(t);
      }, fail);
    };
    refresh();
    const stop = port.watchTabs(refresh);
    return () => {
      seq++;
      stop();
    };
  }, [visible, edit]);
  function run(task: Promise<unknown>) {
    setError("");
    void task.catch(fail);
  }
  return { data, run, error, tabs, visible };
}

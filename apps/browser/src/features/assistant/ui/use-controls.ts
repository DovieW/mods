import { useEffect, useState } from "react";
import { controls, watchControls, type Access } from "../adapters/controls";
export function useControls() {
  const [state, setState] = useState<Access>();
  useEffect(() => {
    let count = 0;
    const update = () => {
      const id = ++count;
      void controls().then((value) => {
        if (id === count) setState(value);
      });
    };
    const detach = watchControls(update);
    update();
    return () => {
      count++;
      detach();
    };
  }, []);
  return state;
}

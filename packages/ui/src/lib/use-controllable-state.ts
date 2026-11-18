import * as React from "react";

interface UseControllableStateParams<T> {
  prop?: T | undefined;
  defaultProp: T;
  onChange?: ((value: T) => void) | undefined;
}

type SetControllableStateValue<T> = React.Dispatch<React.SetStateAction<T>>;

/**
 * Local, dependency-free equivalent of `useControllableState`.
 * Supports both controlled (`prop`) and uncontrolled (`defaultProp`) usage,
 * and notifies `onChange` whenever the resolved value changes.
 */
export function useControllableState<T>({
  prop,
  defaultProp,
  onChange,
}: UseControllableStateParams<T>): [T, SetControllableStateValue<T>] {
  const [uncontrolled, setUncontrolled] = React.useState<T | undefined>(
    defaultProp,
  );
  const isControlled = prop !== undefined;
  const value = (isControlled ? prop : uncontrolled) as T;

  const valueRef = React.useRef(value);
  valueRef.current = value;
  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  const setValue = React.useCallback<SetControllableStateValue<T>>(
    (next) => {
      const previous = valueRef.current;
      const resolved =
        typeof next === "function"
          ? (next as (prev: T) => T)(previous)
          : next;
      if (Object.is(resolved, previous)) return;
      if (!isControlled) {
        setUncontrolled(resolved);
      }
      onChangeRef.current?.(resolved);
    },
    [isControlled],
  );

  return [value, setValue];
}

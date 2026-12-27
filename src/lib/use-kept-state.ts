import * as React from "react"
import { create } from "zustand"

const useKeptStates = create<Readonly<Record<string, unknown>>>(() => ({}))

/**
 * Like `useState`, but the state belongs to `key`, such as a chat. It stays with
 * that chat when another one comes on screen, and is there again on the way back.
 */
export function useKeptState<T>(
  key: string,
  initial: T
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const value = useKeptStates((states) => (key in states ? (states[key] as T) : initial))
  const setValue = React.useCallback(
    (next: React.SetStateAction<T>) =>
      useKeptStates.setState((states) => {
        const before = key in states ? (states[key] as T) : initial
        return { [key]: typeof next === "function" ? (next as (prev: T) => T)(before) : next }
      }),
    [initial, key]
  )
  return [value, setValue]
}

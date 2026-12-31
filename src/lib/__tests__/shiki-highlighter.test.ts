import { expect, it } from "vitest"
import { highlightCodeLines } from "../shiki-highlighter"

it("shares concurrent highlights and evicts older dense files", async () => {
  const lines = Array.from({ length: 4000 }, (_, i) => `const x${i} = foo(${i}) + bar(42)`)
  const render = () => highlightCodeLines(lines, "ts", "dark")
  const [a, b] = await Promise.all([render(), render()])
  expect(a === b).toBe(true)
  expect(await render() === a).toBe(true)
  expect(a.flat().length).toBeGreaterThan(50_000)
  await highlightCodeLines([...lines, "// second file"], "ts", "dark")
  expect(await render() === a).toBe(false)
}, 15_000)

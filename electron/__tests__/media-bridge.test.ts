/** @vitest-environment node */

import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import {
  clearMediaRegistryForTests,
  handleMediaProtocolRequest,
  inspectMediaFile,
  parseByteRangeHeader,
} from "../media-bridge"

describe("media-bridge (token-gated rayu-media:// streaming protocol)", () => {
  let tmpDir: string

  beforeEach(() => {
    clearMediaRegistryForTests()
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rayu-media-test-"))
  })

  afterEach(() => {
    clearMediaRegistryForTests()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it("inspects video, audio, image, SVG, and PDF files and mints unique rayu-media:// URLs", () => {
    const mp4Path = path.join(tmpDir, "demo.mp4")
    const mp3Path = path.join(tmpDir, "clip.mp3")
    const svgPath = path.join(tmpDir, "logo.svg")
    const pdfPath = path.join(tmpDir, "report.pdf")

    fs.writeFileSync(mp4Path, Buffer.from("0123456789abcdef"))
    fs.writeFileSync(mp3Path, Buffer.from("ID3audio"))
    fs.writeFileSync(svgPath, '<svg viewBox="0 0 10 10"><circle r="4"/></svg>')
    fs.writeFileSync(pdfPath, Buffer.from("%PDF-1.7\n"))

    const video = inspectMediaFile(tmpDir, "demo.mp4")
    expect(video.category).toBe("video")
    expect(video.mime).toBe("video/mp4")
    expect(video.mediaUrl).toMatch(
      /^rayu-media:\/\/asset\/[a-f0-9]{32}\/demo\.mp4\?v=\d+$/
    )
    expect(video.sizeBytes).toBe(16)

    const audio = inspectMediaFile(tmpDir, "clip.mp3")
    expect(audio.category).toBe("audio")
    expect(audio.mime).toBe("audio/mpeg")

    const svg = inspectMediaFile(tmpDir, "logo.svg")
    expect(svg.category).toBe("image")
    expect(svg.mime).toBe("image/svg+xml")
    expect(svg.textContent).toContain("<svg viewBox")

    const pdf = inspectMediaFile(tmpDir, "report.pdf")
    expect(pdf.category).toBe("pdf")
    expect(pdf.mime).toBe("application/pdf")
  })

  it("rejects non-media extensions and missing files", () => {
    const secretPath = path.join(tmpDir, ".env")
    fs.writeFileSync(secretPath, "API_KEY=secret")

    expect(() => inspectMediaFile(tmpDir, ".env")).toThrow(/Unsupported media/i)
    expect(() => inspectMediaFile(tmpDir, "missing.mp4")).toThrow(/not found/i)
  })

  it("streams full GET, HEAD, HTTP 206 byte ranges, suffix ranges, and 416/404 guards", async () => {
    const payload = "ABCDEFGHIJKLMNOP"
    const videoPath = path.join(tmpDir, "brag clip.mp4")
    fs.writeFileSync(videoPath, payload, "utf8")

    const asset = inspectMediaFile(tmpDir, "brag clip.mp4")

    // Full GET
    const fullRes = await handleMediaProtocolRequest(new Request(asset.mediaUrl))
    expect(fullRes.status).toBe(200)
    expect(fullRes.headers.get("content-type")).toBe("video/mp4")
    expect(fullRes.headers.get("accept-ranges")).toBe("bytes")
    expect(fullRes.headers.get("content-length")).toBe("16")
    expect(await fullRes.text()).toBe(payload)

    // HEAD request
    const headRes = await handleMediaProtocolRequest(
      new Request(asset.mediaUrl, { method: "HEAD" })
    )
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get("content-length")).toBe("16")
    expect(await headRes.text()).toBe("")

    // Partial Range: bytes=2-5 -> "CDEF"
    const partialRes = await handleMediaProtocolRequest(
      new Request(asset.mediaUrl, { headers: { Range: "bytes=2-5" } })
    )
    expect(partialRes.status).toBe(206)
    expect(partialRes.headers.get("content-range")).toBe("bytes 2-5/16")
    expect(partialRes.headers.get("content-length")).toBe("4")
    expect(await partialRes.text()).toBe("CDEF")

    // Open-ended Range: bytes=12- -> "MNOP"
    const tailRes = await handleMediaProtocolRequest(
      new Request(asset.mediaUrl, { headers: { Range: "bytes=12-" } })
    )
    expect(tailRes.status).toBe(206)
    expect(tailRes.headers.get("content-range")).toBe("bytes 12-15/16")
    expect(await tailRes.text()).toBe("MNOP")

    // Suffix Range: bytes=-3 -> "NOP"
    const suffixRes = await handleMediaProtocolRequest(
      new Request(asset.mediaUrl, { headers: { Range: "bytes=-3" } })
    )
    expect(suffixRes.status).toBe(206)
    expect(suffixRes.headers.get("content-range")).toBe("bytes 13-15/16")
    expect(await suffixRes.text()).toBe("NOP")

    // Out-of-bounds Range -> 416
    const oobRes = await handleMediaProtocolRequest(
      new Request(asset.mediaUrl, { headers: { Range: "bytes=999-" } })
    )
    expect(oobRes.status).toBe(416)
    expect(oobRes.headers.get("content-range")).toBe("bytes */16")

    // Unknown token -> 404
    const notFoundRes = await handleMediaProtocolRequest(
      new Request("rayu-media://asset/00000000000000000000000000000000/fake.mp4")
    )
    expect(notFoundRes.status).toBe(404)
  })

  it("decodes URI-encoded file paths and refreshes cache-buster when file mtime changes", () => {
    const spacedPath = path.join(tmpDir, "my demo clip.mp4")
    fs.writeFileSync(spacedPath, Buffer.from("initial-bytes"))

    const first = inspectMediaFile(tmpDir, "my%20demo%20clip.mp4")
    expect(first.filePath).toBe(spacedPath)
    expect(first.fileName).toBe("my demo clip.mp4")

    const bumpedTime = new Date(Date.now() + 5000)
    fs.utimesSync(spacedPath, bumpedTime, bumpedTime)
    const second = inspectMediaFile(tmpDir, "my demo clip.mp4")
    expect(second.token).toBe(first.token)
    expect(second.mediaUrl).not.toBe(first.mediaUrl)
  })

  it("parses byte range header edge cases accurately", () => {
    expect(parseByteRangeHeader("bytes=0-0", 10)).toEqual({ start: 0, end: 0 })
    expect(parseByteRangeHeader("bytes=5-999", 10)).toEqual({ start: 5, end: 9 })
    expect(parseByteRangeHeader("bytes=8-4", 10)).toBe("unsatisfiable")
    expect(parseByteRangeHeader("bytes=-0", 10)).toBe("unsatisfiable")
    expect(parseByteRangeHeader("items=0-5", 10)).toBeNull()
  })
})

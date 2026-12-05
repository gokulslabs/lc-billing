import { afterEach, describe, expect, it, vi } from "vitest";
import { retryTemporarySignIn, staffSignInMessage } from "./staff-sign-in";

afterEach(() => vi.useRealTimers());

describe("staff sign-in retry", () => {
  it("retries a temporary response once and returns the successful session", async () => {
    vi.useFakeTimers();
    const request = vi
      .fn()
      .mockResolvedValueOnce({ error: { status: 503 } })
      .mockResolvedValueOnce({ error: null, data: "session" });
    const pending = retryTemporarySignIn(request);
    await vi.advanceTimersByTimeAsync(400);
    await expect(pending).resolves.toEqual({ error: null, data: "session" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("retries a network exception without reporting a bad password", async () => {
    vi.useFakeTimers();
    const request = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce({ error: { status: 0 } });
    const pending = retryTemporarySignIn(request);
    await vi.advanceTimersByTimeAsync(400);
    const { error } = await pending;
    expect(request).toHaveBeenCalledTimes(2);
    expect(staffSignInMessage(error)).toContain("couldn't connect");
  });

  it.each([
    [{ code: "invalid_credentials", status: 400 }, "password is incorrect"],
    [{ code: "over_request_rate_limit", status: 429 }, "Too many sign-in attempts"],
  ])("does not retry a rejected sign-in", async (error, message) => {
    const request = vi.fn().mockResolvedValue({ error });
    await expect(retryTemporarySignIn(request)).resolves.toEqual({ error });
    expect(request).toHaveBeenCalledOnce();
    expect(staffSignInMessage(error)).toContain(message);
  });
});

type SignInFailure = {
  name?: string;
  code?: string | undefined;
  status?: number | undefined;
};

function isTemporary(error: SignInFailure | null | undefined) {
  const status = error?.status;
  if (status === 429 || error?.code === "over_request_rate_limit") return false;
  return (
    error?.name === "AuthRetryableFetchError" ||
    error?.name === "TypeError" ||
    status === 0 ||
    status === 408 ||
    (status !== undefined && status >= 500 && status <= 599)
  );
}

export async function retryTemporarySignIn<T extends { error: SignInFailure | null }>(
  request: () => PromiseLike<T>,
): Promise<T> {
  async function attempt() {
    try {
      return await request();
    } catch (error) {
      if (error instanceof TypeError) return { failure: error } as const;
      throw error;
    }
  }

  const first = await attempt();
  if (!("failure" in first ? isTemporary(first.failure) : isTemporary(first.error))) {
    if ("failure" in first) throw first.failure;
    return first;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 400));
  const second = await attempt();
  if ("failure" in second) throw second.failure;
  return second;
}

export function staffSignInMessage(error: SignInFailure | null | undefined) {
  if (error?.code === "invalid_credentials") return "Email, mobile, or password is incorrect.";
  if (error?.status === 429 || error?.code === "over_request_rate_limit")
    return "Too many sign-in attempts. Wait a moment and try again.";
  if (isTemporary(error)) return "The sign-in service couldn't connect. Try again in a moment.";
  return "We couldn't sign you in. Try again or ask the shop admin for help.";
}

// Chromium's headless shell can crash while it starts on the arm64 runner: it took SIGSEGV before it
// accepted a connection and blocked 6.3.0-rc.2 (ENG-8126). The launch touches nothing in the image under
// test, so it is safe to repeat. Only the launch is repeated: the journey that follows runs once, and a
// crash on every attempt still fails the smoke. Each repeat is announced, so it never hides in a green run.
export const launchSmokeBrowser = async (launch, { attempts = 3, warn = console.warn } = {}) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await launch();
    } catch (error) {
      if (attempt >= attempts) throw error;
      const reason = String(error?.message ?? error).split("\n")[0];
      warn(`::warning::Browser failed to launch (attempt ${attempt} of ${attempts}), retrying: ${reason}`);
    }
  }
};

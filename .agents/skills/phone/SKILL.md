---
name: phone
description: >-
  Use when the user says "phone", "/phone", "$phone", "show me on my phone/device" or "run it on my iPhone". Serves the
  current checkout (or a PR) from the local sandbox with ./dev.sh and installs the Debug iOS build on the paired
  iPhone. Leaves the server running for the user to try it.
---

# Run the current work on the phone

`dev.sh` at the repo root does the work. It serves the web app from this Mac's sandbox database and, with `--install`,
builds the iOS app in Debug, installs it on the paired iPhone and opens it. Setup and options are in
[`cmd/next-app/README.md`, "Testing on a device"](../../../cmd/next-app/README.md#testing-on-a-device). Read that section
before you change how this runs.

1. **Which work.** Use the checkout the session is working in: the worktree, not the main checkout, when they differ. If
   the user names a PR number, pass it, and dev.sh finds the folder with that branch. Uncommitted changes are included, so
   you don't need to commit first.
2. **Flags.** Use `--install` by default. Use `--xcode` instead when the user wants logs or the debugger: it opens Xcode
   on the phone and the user presses Run. Add `--restore` only when dev.sh says a migration was edited after it ran.
3. **Run it in the background.** dev.sh keeps serving until it is stopped, so start it as a background or long-running
   command, never a foreground call that blocks the session. From the checkout's root:

   ```bash
   ./dev.sh --install          # this checkout
   ./dev.sh 612 --install      # the folder that has PR #612's branch
   ```

4. **Wait for it to finish starting.** dev.sh prints `==> Serving <origin> (Ctrl-C to stop)` before it knows how the phone
   step went and before Next.js is up, so that banner alone isn't success. Keep reading until all of these are known:
   - **Phone step.** The line right after the banner may be `dev.sh: not installed on your iPhone: …`. Then the web app
     is still served but nothing new is on the phone. Pass the reason on: usually the build failed (the log path is in
     the line), the phone is locked or out of reach, or `SANDBOX_DEVICE` is unset with several devices paired.
   - **Server ready.** Next.js prints `✓ Ready in …`. The app is opened on the phone only after that, and a successful
     launch prints nothing. `==> Installed. Unlock your phone and open PWUsage.` means it is installed but couldn't be
     opened.
   - **Fatal.** Any other line starting with `dev.sh:` stops it. Report that line word for word.

   The first iOS build takes a few minutes. Don't treat a quiet wait as a failure.
5. **Port 5173 in use.** dev.sh stops and names the process. That is usually an earlier dev.sh, perhaps from another
   checkout. Ask before you stop it, because the user may still be testing there.
6. **Hand back.** Say what is on the phone (branch, or PR and commit), the origin it talks to, and that the server
   keeps running until it is stopped. Leave it running, and stop it only when asked.

Things to say only when they apply:
- The sandbox's scheduled jobs don't run.
- A battery hold started from the sandbox build changes the real Powerwall, and nothing restores it automatically.
- A screen that loads instantly on the local server may need a slower network (or a throttled build) before a loading
  state can be seen.

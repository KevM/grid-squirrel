/** The emailed sign-in switch. Read on every call so flipping the env var needs no rebuild. */
export function accountsSignInEnabled(): boolean {
    return process.env.ACCOUNTS_SIGN_IN === 'on';
}

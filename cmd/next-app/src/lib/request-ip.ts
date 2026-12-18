/** Caller address for IP-based limits: x-real-ip (set by the Vercel edge), else the first forwarded hop. */
export function requestIp(request: Request): string {
    const realIp = request.headers.get('x-real-ip')?.trim();
    if (realIp) return realIp;
    const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (forwardedFor) return forwardedFor;
    return 'unknown';
}

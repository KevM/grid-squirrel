export interface MemberIdentity {
    name: string | null;
    email: string | null;
}

export function memberLabel({ name, email }: MemberIdentity): string {
    const match = /^([^@\s])[^@\s]*@([^@\s])[^@\s]*$/u.exec(email?.trim() ?? '');
    const masked = match ? `${match[1]}***@${match[2]}***` : null;
    const display = name?.trim();
    return [display && !display.includes('@') ? display : null, masked].filter(Boolean).join(' · ') || 'Another member';
}

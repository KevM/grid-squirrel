-- Migration: home_invitation
-- Created at: 2026-12-29T16:11:03.003Z

BEGIN;
SET LOCAL lock_timeout='3s';

-- The public cancellation handle is independent of the secret delivered by email.
-- Keep lifecycle timestamps for audit. Never persist a bearer secret or address.
CREATE TABLE IF NOT EXISTS public."HomeInvitation" (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    home_id uuid NOT NULL,
    issuer text NOT NULL,
    FOREIGN KEY (home_id,issuer) REFERENCES public."HomeMembership"(home_id,account_id) ON DELETE CASCADE,
    token_hash bytea NOT NULL UNIQUE,
    recipient_hash bytea NOT NULL,
    issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '168 hours',
    revoked_at timestamptz,
    accepted_at timestamptz,
    accepted_by text REFERENCES public."User"(id) ON DELETE SET NULL,
    CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE INDEX IF NOT EXISTS home_invitation_issuer ON public."HomeInvitation"(home_id,issuer);
CREATE INDEX IF NOT EXISTS home_invitation_accepted ON public."HomeInvitation"(accepted_by);
ALTER TABLE public."HomeInvitation" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public."HomeInvitation" FROM PUBLIC,anon,authenticated,service_role;

-- Losing authority invalidates outstanding links even if the admin later returns.
CREATE OR REPLACE FUNCTION public.retire_home_invitations() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    UPDATE public."HomeInvitation" SET revoked_at=clock_timestamp()
    WHERE home_id=OLD.home_id AND issuer=OLD.account_id AND accepted_at IS NULL AND revoked_at IS NULL;
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.retire_home_invitations() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS retire_home_invitations ON public."HomeMembership";
CREATE TRIGGER retire_home_invitations AFTER UPDATE OF role,suspended_at ON public."HomeMembership"
    FOR EACH ROW WHEN (OLD.role='admin' AND (NEW.role<>'admin' OR NEW.suspended_at IS NOT NULL))
    EXECUTE FUNCTION public.retire_home_invitations();

CREATE OR REPLACE FUNCTION public.home_invitation_admin(target uuid,actor text,version integer)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    PERFORM FROM public."User" WHERE id=actor AND is_active AND session_version=version
        AND email_verified_at IS NOT NULL AND nullif(btrim(email),'') IS NOT NULL FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    PERFORM FROM public."Home" WHERE id=target FOR NO KEY UPDATE;
    PERFORM FROM public."HomeMembership" WHERE home_id=target AND account_id=actor
        AND role='admin' AND suspended_at IS NULL FOR SHARE;
    RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION public.issue_home_invitation(target uuid,actor text,version integer,address text)
RETURNS TABLE(invitation_id uuid,secret uuid) LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF address IS NULL OR btrim(address) !~ '^[^@[:space:]]+@[^@[:space:]]+$'
       OR NOT public.home_invitation_admin(target,actor,version) THEN RETURN; END IF;
    secret:=gen_random_uuid();
    INSERT INTO public."HomeInvitation"(home_id,issuer,token_hash,recipient_hash)
    VALUES (target,actor,sha256(uuid_send(secret)),sha256(uuid_send(secret)||convert_to(lower(btrim(address)),'UTF8')))
    RETURNING id INTO invitation_id;
    RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION public.revoke_home_invitation(target uuid,actor text,version integer,handle uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
    IF NOT public.home_invitation_admin(target,actor,version) THEN RETURN false; END IF;
    UPDATE public."HomeInvitation" SET revoked_at=clock_timestamp()
    WHERE id=handle AND home_id=target AND accepted_at IS NULL AND revoked_at IS NULL;
    RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION public.accept_home_invitation(target uuid,actor text,version integer,secret uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
    sender text;
    address text;
    handle uuid;
BEGIN
    SELECT issuer INTO sender FROM public."HomeInvitation"
    WHERE token_hash=sha256(uuid_send(secret)) AND home_id=target;
    IF NOT FOUND OR sender=actor THEN RETURN false; END IF;
    -- Match account folding's lock order. Recheck the invitation after waiting.
    PERFORM FROM public."User" WHERE id IN (sender,actor) ORDER BY id FOR UPDATE;
    SELECT lower(btrim(email)) INTO address FROM public."User"
    WHERE id=actor AND is_active AND session_version=version AND email_verified_at IS NOT NULL;
    IF nullif(address,'') IS NULL OR NOT EXISTS (SELECT FROM public."User" WHERE id=sender AND is_active)
        THEN RETURN false; END IF;
    PERFORM FROM public."Home" WHERE id=target FOR NO KEY UPDATE;
    PERFORM FROM public."HomeMembership" WHERE home_id=target AND account_id=sender
        AND role='admin' AND suspended_at IS NULL FOR SHARE;
    IF NOT FOUND OR EXISTS (SELECT FROM public."HomeMembershipRemoval" WHERE home_id=target AND account_id=actor)
        THEN RETURN false; END IF;
    SELECT id INTO handle FROM public."HomeInvitation"
    WHERE home_id=target AND issuer=sender AND token_hash=sha256(uuid_send(secret))
        AND recipient_hash=sha256(uuid_send(secret)||convert_to(address,'UTF8'))
        AND revoked_at IS NULL AND accepted_at IS NULL AND expires_at>clock_timestamp() FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    -- Confirmation of an existing conditional member and readmission are separate decisions.
    INSERT INTO public."HomeMembership"(home_id,account_id,role,basis,confirmed_by_account_id)
    VALUES(target,actor,'member','explicit',sender) ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE public."HomeInvitation" SET accepted_at=clock_timestamp(),accepted_by=actor WHERE id=handle;
    RETURN true;
END $$;

REVOKE ALL ON FUNCTION public.home_invitation_admin(uuid,text,integer),
    public.issue_home_invitation(uuid,text,integer,text),public.revoke_home_invitation(uuid,text,integer,uuid),
    public.accept_home_invitation(uuid,text,integer,uuid) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;

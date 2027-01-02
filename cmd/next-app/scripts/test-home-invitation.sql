\set ON_ERROR_STOP on
\ir assert-migration-copy.sql
BEGIN;
DO $$
DECLARE
    target uuid;
    other uuid;
    invite record;
    admin_version integer;
    member_version integer;
BEGIN
    IF current_database()<>'readiness' OR inet_server_addr() IS NOT NULL THEN
        RAISE EXCEPTION 'Unexpected invitation fixture';
    END IF;
    IF has_table_privilege('authenticated','"HomeInvitation"','select')
        OR has_function_privilege('anon','issue_home_invitation(uuid,text,integer,text)','execute')
        OR has_function_privilege('service_role','accept_home_invitation(uuid,text,integer,uuid)','execute') THEN
        RAISE EXCEPTION 'Invitation exposed';
    END IF;
    SELECT home_id INTO STRICT target FROM "HomeMembership" WHERE account_id='retired-member';
    INSERT INTO "User"(id,roles,is_active) VALUES ('guest','{}',true);
    INSERT INTO "Home" DEFAULT VALUES RETURNING id INTO other;
    UPDATE "User" SET email=id||'@example.invalid',email_verified_at=now(),is_active=true
        WHERE id='retired-admin' RETURNING session_version INTO STRICT admin_version;
    UPDATE "User" SET email='guest@example.invalid',email_verified_at=NULL,is_active=true
        WHERE id='guest' RETURNING session_version INTO STRICT member_version;
    INSERT INTO "HomeMembership"(home_id,account_id,role,basis)
        VALUES(target,'retired-admin','admin','explicit'),(other,'retired-admin','admin','explicit');
    IF EXISTS (SELECT FROM issue_home_invitation(target,'retired-admin',admin_version+1,'guest@example.invalid'))
        OR EXISTS (SELECT FROM issue_home_invitation(target,'guest',member_version,'guest@example.invalid')) THEN
        RAISE EXCEPTION 'Invalid invitation issuer';
    END IF;
    SELECT * INTO STRICT invite FROM issue_home_invitation(target,'retired-admin',admin_version,' Guest@EXAMPLE.invalid ');
    IF accept_home_invitation(target,'guest',member_version,invite.secret) THEN
        RAISE EXCEPTION 'Unverified recipient';
    END IF;
    UPDATE "User" SET email_verified_at=now(),email='different@example.invalid' WHERE id='guest';
    IF accept_home_invitation(target,'guest',member_version,invite.secret) THEN
        RAISE EXCEPTION 'Wrong recipient';
    END IF;
    UPDATE "User" SET email='guest@example.invalid' WHERE id='guest';
    IF accept_home_invitation(other,'guest',member_version,invite.secret)
        OR accept_home_invitation(target,'guest',member_version+1,invite.secret)
        OR accept_home_invitation(target,'guest',member_version,invite.invitation_id)
        OR revoke_home_invitation(other,'retired-admin',admin_version,invite.invitation_id)
        OR revoke_home_invitation(target,'guest',member_version,invite.invitation_id) THEN
        RAISE EXCEPTION 'Invalid invitation scope';
    END IF;
    IF NOT revoke_home_invitation(target,'retired-admin',admin_version,invite.invitation_id)
        OR accept_home_invitation(target,'guest',member_version,invite.secret) THEN
        RAISE EXCEPTION 'Cancellation failed';
    END IF;
    SELECT * INTO STRICT invite FROM issue_home_invitation(target,'retired-admin',admin_version,'guest@example.invalid');
    UPDATE "HomeInvitation" SET expires_at=now() WHERE id=invite.invitation_id;
    IF accept_home_invitation(target,'guest',member_version,invite.secret) THEN
        RAISE EXCEPTION 'Expired invitation';
    END IF;
    SELECT * INTO STRICT invite FROM issue_home_invitation(target,'retired-admin',admin_version,'guest@example.invalid');
    UPDATE "HomeMembership" SET suspended_at=now() WHERE home_id=target AND account_id='retired-admin';
    UPDATE "HomeMembership" SET suspended_at=NULL WHERE home_id=target AND account_id='retired-admin';
    IF accept_home_invitation(target,'guest',member_version,invite.secret) THEN
        RAISE EXCEPTION 'Suspension revived invitation';
    END IF;
    SELECT * INTO STRICT invite FROM issue_home_invitation(target,'retired-admin',admin_version,'guest@example.invalid');
    INSERT INTO "HomeMembershipRemoval"(home_id,account_id) VALUES(target,'guest');
    IF accept_home_invitation(target,'guest',member_version,invite.secret) THEN
        RAISE EXCEPTION 'Removal overridden';
    END IF;
    DELETE FROM "HomeMembershipRemoval" WHERE home_id=target;
    IF NOT accept_home_invitation(target,'guest',member_version,invite.secret) THEN
        RAISE EXCEPTION 'Acceptance failed';
    END IF;
    IF NOT EXISTS (SELECT FROM "HomeMembership" WHERE home_id=target AND account_id='guest'
        AND role='member' AND basis='explicit' AND confirmed_by_account_id='retired-admin')
        OR EXISTS (SELECT FROM "SiteMember" WHERE user_id='guest')
        OR NOT EXISTS (SELECT FROM "HomeInvitation" WHERE id=invite.invitation_id
            AND accepted_at IS NOT NULL AND accepted_by='guest')
        OR EXISTS (SELECT FROM issue_home_invitation(target,'guest',member_version,'third@example.invalid'))
        OR revoke_home_invitation(target,'retired-admin',admin_version,invite.invitation_id) THEN
        RAISE EXCEPTION 'Unexpected membership or audit state';
    END IF;
    DELETE FROM "HomeMembership" WHERE home_id=target AND account_id='guest';
    IF accept_home_invitation(target,'guest',member_version,invite.secret) THEN
        RAISE EXCEPTION 'Invitation reused';
    END IF;
END $$;
ROLLBACK;

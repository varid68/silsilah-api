-- A new password signs that account out everywhere, however the password was changed
-- (the script or the Supabase dashboard). Local test databases have no auth.users.
DO $outer$
BEGIN
    IF to_regclass('auth.users') IS NULL THEN
        RETURN;
    END IF;

    -- SECURITY DEFINER: Supabase Auth updates the password with a role that cannot
    -- reach silsilah_auth.
    CREATE FUNCTION silsilah_auth.end_sessions_on_password_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $fn$
    BEGIN
        DELETE FROM silsilah_auth.contact_session WHERE user_id = NEW.id;
        RETURN NEW;
    END;
    $fn$;
    REVOKE ALL ON FUNCTION silsilah_auth.end_sessions_on_password_change() FROM PUBLIC;

    CREATE TRIGGER silsilah_end_sessions_on_password_change
    AFTER UPDATE OF encrypted_password ON auth.users
    FOR EACH ROW
    WHEN (OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password)
    EXECUTE FUNCTION silsilah_auth.end_sessions_on_password_change();
END;
$outer$;

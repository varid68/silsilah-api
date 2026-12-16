BEGIN;

-- NULL means the gender is not known yet. It is owned by the database, like the domicile city:
-- the family source file does not carry it.
CREATE TYPE "Gender" AS ENUM ('male', 'female');

ALTER TABLE "Person" ADD COLUMN "gender" "Gender";

COMMIT;

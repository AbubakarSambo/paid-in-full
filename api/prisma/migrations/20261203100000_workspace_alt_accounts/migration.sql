-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN     "monnify_alt_account_refs" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "monnify_alt_account_numbers" TEXT[] DEFAULT ARRAY[]::TEXT[];

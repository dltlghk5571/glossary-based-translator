-- Guard: pending suggestions would be lost when GlossarySuggestion is dropped.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "GlossarySuggestion" WHERE "status" = 'pending') THEN
    RAISE EXCEPTION '제안함에 pending 제안이 남아 있습니다. README 배포 순서 2단계에서 먼저 처리하세요.';
  END IF;
END $$;

-- CreateTable
CREATE TABLE "Organization" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Organization_code_key" ON "Organization"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Organization_name_key" ON "Organization"("name");

-- Seed: common book, reference book, 34 organizations
INSERT INTO "Organization" ("code", "name", "kind") VALUES
    ('common', '공통 단어장', 'common'),
    ('reference', '참고 단어장', 'reference'),
    ('org01', '중앙집행위원회', 'org'),
    ('org02', '중앙선거관리위원회', 'org'),
    ('org03', '학생복지위원회', 'org'),
    ('org04', '행사준비위원회 상상효과', 'org'),
    ('org05', '학생문화공간위원회', 'org'),
    ('org06', '문화자치위원회', 'org'),
    ('org07', '학부 생활관자치회', 'org'),
    ('org08', '학생·소수자인권위원회', 'org'),
    ('org09', 'G-ink (Green in KAIST)', 'org'),
    ('org10', 'SPARCS', 'org'),
    ('org11', 'VOK (Voice of KAIST)', 'org'),
    ('org12', 'ELKA', 'org'),
    ('org13', 'KAIST 글로벌학생봉사단', 'org'),
    ('org14', '새내기학생회', 'org'),
    ('org15', '학부 동아리연합회', 'org'),
    ('org16', '건설및환경공학과 학생회', 'org'),
    ('org17', '기계공학과 학생회', 'org'),
    ('org18', '기술경영학부 학생회', 'org'),
    ('org19', '뇌인지과학과 학생회', 'org'),
    ('org20', '물리학과 학생회', 'org'),
    ('org21', '바이오및뇌공학과 학생회', 'org'),
    ('org22', '산업디자인학과 학생회', 'org'),
    ('org23', '산업및시스템공학과 학생회', 'org'),
    ('org24', '생명과학과 학생회', 'org'),
    ('org25', '생명화학공학과 학생회', 'org'),
    ('org26', '수리과학과 학생회', 'org'),
    ('org27', '신소재공학과 학생회', 'org'),
    ('org28', '원자력및양자공학과 학생회', 'org'),
    ('org29', '융합인재학부 학생회', 'org'),
    ('org30', '전기및전자공학부 학생회', 'org'),
    ('org31', '전산학부 학생회', 'org'),
    ('org32', '항공우주공학과 학생회', 'org'),
    ('org33', '화학과 학생회', 'org'),
    ('org34', 'AI컴퓨팅학과', 'org');

-- AlterTable (nullable first, backfill, then NOT NULL)
ALTER TABLE "Glossary" ADD COLUMN     "approvedSnapshot" JSONB,
ADD COLUMN     "essential" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "organizationId" INTEGER;

-- Legacy terms move to the reference book; deprecated and other non-live statuses become rejected
UPDATE "Glossary" SET "organizationId" = (SELECT "id" FROM "Organization" WHERE "code" = 'reference');
ALTER TABLE "Glossary" ALTER COLUMN "organizationId" SET NOT NULL;
UPDATE "Glossary" SET "status" = 'rejected' WHERE "status" NOT IN ('approved', 'pending');

-- DropIndex
DROP INDEX "Glossary_korean_key";

-- CreateIndex
CREATE INDEX "Glossary_organizationId_idx" ON "Glossary"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "Glossary_organizationId_korean_key" ON "Glossary"("organizationId", "korean");

-- AddForeignKey
ALTER TABLE "Glossary" ADD CONSTRAINT "Glossary_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "organizationId" INTEGER,
ALTER COLUMN "role" SET DEFAULT 'org_user';

UPDATE "User" SET "role" = 'reviewer' WHERE "role" = 'editor';
UPDATE "User" SET "role" = 'org_user' WHERE "role" = 'user';

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "GlossaryType" (
    "value" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "GlossaryType_pkey" PRIMARY KEY ("value")
);

-- CreateIndex
CREATE UNIQUE INDEX "GlossaryType_label_key" ON "GlossaryType"("label");

INSERT INTO "GlossaryType" ("value", "label", "sortOrder") VALUES
    ('General', '일반', 1),
    ('Organization', '기구', 2),
    ('Regulation', '규정', 3),
    ('Role/Position', '직책', 4),
    ('Election', '선거', 5),
    ('Finance', '재정', 6),
    ('Meeting/Procedure', '회의·절차', 7),
    ('Academic', '학사', 8),
    ('Internal', '내부·기타', 9);

-- CreateTable
CREATE TABLE "Feedback" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Feedback_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- DropForeignKey
ALTER TABLE "GlossarySuggestion" DROP CONSTRAINT "GlossarySuggestion_userId_fkey";

-- DropTable
DROP TABLE "GlossarySuggestion";

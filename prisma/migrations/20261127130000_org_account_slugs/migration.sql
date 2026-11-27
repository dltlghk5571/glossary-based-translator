-- English account-name stems, from the 2026 공통 단어사전 sheet.
ALTER TABLE "Organization" ADD COLUMN "slug" TEXT;
CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");

UPDATE "Organization" o SET "slug" = v.slug
FROM (VALUES
  ('org01', 'central_executive_committee'),
  ('org02', 'central_election_committee'),
  ('org03', 'student_welfare_committee'),
  ('org04', 'festival_preparation_committee_imagination_effect'),
  ('org05', 'student_cultural_space_committee'),
  ('org06', 'culture_autonomous_committee'),
  ('org07', 'undergraduate_dormitory_council'),
  ('org08', 'student_minority_human_rights_committee'),
  ('org09', 'g_ink'),
  ('org10', 'sparcs'),
  ('org11', 'vok'),
  ('org12', 'elka'),
  ('org13', 'global_student_volunteers'),
  ('org14', 'freshmen_student_council'),
  ('org15', 'undergraduate_student_clubs_union'),
  ('org16', 'civil_and_environmental_engineering'),
  ('org17', 'mechanical_engineering'),
  ('org18', 'business_and_technology_management'),
  ('org19', 'brain_cognitive_sciences'),
  ('org20', 'physics'),
  ('org21', 'bio_and_brain_engineering'),
  ('org22', 'industrial_design'),
  ('org23', 'industrial_systems_engineering'),
  ('org24', 'biological_sciences'),
  ('org25', 'chemical_biomolecular_engineering'),
  ('org26', 'mathematical_sciences'),
  ('org27', 'materials_science_and_engineering'),
  ('org28', 'nuclear_quantum_engineering'),
  ('org29', 'transdisciplinary_studies'),
  ('org30', 'electrical_engineering'),
  ('org31', 'computing'),
  ('org32', 'aerospace_engineering'),
  ('org33', 'chemistry'),
  ('org34', 'ai_computing')
) AS v(code, slug)
WHERE o.code = v.code;

-- Rename accounts still on the code-based name (orgNN_reviewer -> <slug>_reviewer).
UPDATE "User" u SET "username" = o."slug" || substr(u."username", length(o."code") + 1)
FROM "Organization" o
WHERE u."organizationId" = o."id"
  AND o."slug" IS NOT NULL
  AND u."username" IN (o."code" || '_reviewer', o."code" || '_user');

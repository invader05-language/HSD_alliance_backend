DO $$
DECLARE
  invalid_values text;
BEGIN
  SELECT string_agg(DISTINCT "baize_direction", ', ' ORDER BY "baize_direction")
    INTO invalid_values
  FROM "people"
  WHERE "baize_direction" IS NOT NULL
    AND "baize_direction" NOT IN (
      'HARMONYOS_DEVELOPMENT', 'BACKEND_ARCHITECTURE', 'AIGC_LARGE_MODEL', 'UI_UX_DESIGN', 'EMBEDDED_DEVELOPMENT',
      '鸿蒙开发', '后端架构', '大模型AIGC', 'UI/UX设计', '嵌入式开发'
    );

  IF invalid_values IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot migrate people.baize_direction: unsupported legacy value(s): %', invalid_values
      USING ERRCODE = '22023';
  END IF;
END $$;

ALTER TABLE "people"
  ALTER COLUMN "baize_direction" TYPE "BaizeDirection"
  USING (
    CASE "baize_direction"
      WHEN '鸿蒙开发' THEN 'HARMONYOS_DEVELOPMENT'
      WHEN '后端架构' THEN 'BACKEND_ARCHITECTURE'
      WHEN '大模型AIGC' THEN 'AIGC_LARGE_MODEL'
      WHEN 'UI/UX设计' THEN 'UI_UX_DESIGN'
      WHEN '嵌入式开发' THEN 'EMBEDDED_DEVELOPMENT'
      ELSE "baize_direction"
    END
  )::"BaizeDirection";

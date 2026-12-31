# TrueDiet Nutrition Facts scanner API contract (not implemented)

This is an implementation-ready contract only. No scanner route or paid OCR provider is enabled.

## Request

`POST /api/nutrition-scans` (authenticated, user-scoped, future)

```json
{
  "input": { "kind": "barcode", "value": "012345678901" },
  "locale": "en-US"
}
```

For OCR, the approved implementation must define whether `input` carries a short-lived upload reference or a processed field set. Raw images must not be retained by default. A future upload flow must validate MIME type, byte size, dimensions and malware/content policy before processing.

## Normalized response

```json
{
  "scan": {
    "id": "uuid",
    "source": "barcode|ocr|manual",
    "confidence": 0.0,
    "servingSize": { "value": 0, "unit": "g|ml|other" },
    "servingsPerContainer": 0,
    "nutrients": {
      "calories": { "value": 0, "unit": "kcal" },
      "totalFat": { "value": 0, "unit": "g" },
      "saturatedFat": { "value": 0, "unit": "g" },
      "transFat": { "value": 0, "unit": "g" },
      "cholesterol": { "value": 0, "unit": "mg" },
      "sodium": { "value": 0, "unit": "mg" },
      "totalCarbohydrate": { "value": 0, "unit": "g" },
      "dietaryFiber": { "value": 0, "unit": "g" },
      "totalSugars": { "value": 0, "unit": "g" },
      "addedSugars": { "value": 0, "unit": "g" },
      "protein": { "value": 0, "unit": "g" }
    },
    "needsCorrection": false
  }
}
```

The client must let the user correct every parsed field and clearly label estimates. Stable errors should distinguish invalid input (`400`), unsupported format (`415`), provider timeout (`504`), rate limit (`429`), not found (`404`) and unavailable provider (`503`). Provider, image retention, cost, supported markets and allergen taxonomy remain owner/privacy decisions.

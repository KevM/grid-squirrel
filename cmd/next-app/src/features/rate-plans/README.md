# Rate plans

Start with `components/TariffList.tsx` for the plan list, `RatePlanChangeDialog.tsx` for editing and `TeslaSyncDialog.tsx` for reviewing a write to Tesla. The editor calls the HTTP adapter in `components/rate-plan-client.ts`.

- `contracts/tariff-contract.ts` defines the browser and HTTP types, including sync preview, adjustments, problems and outcomes. Browser code must be able to describe a sync without importing a Tesla client or repository.
- `domain/rate-plan-editor.ts` owns editing and review decisions. Use `domain/rate-plan-eligibility.ts` to determine available sources.
- `presentation/rate-plan-presentation.ts` formats plan dates, ranges and sync status.

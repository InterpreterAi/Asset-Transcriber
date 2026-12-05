/**
 * Pricing copy shared by the public landing page, /pricing, and the in-app upgrade modal.
 * Customer-facing catalog is Starter + Basic + Professional (Platinum remains admin-only).
 * Starter is the Soniox X stack (`starter-soniox-x`). Customers only see the name Starter.
 */

import { WORKSPACE_LANGUAGE_COUNT } from "./workspace-languages";

export const SUPPORTED_LANGUAGES_FEATURE = `${WORKSPACE_LANGUAGE_COUNT}+ supported languages`;

export const PRICING_SHARED_FEATURES_SECTION_TITLE = "On every plan";

export const PRICING_SHARED_FEATURES: readonly string[] = [
  "Real-time transcription and translation",
  "Speaker identification",
  "Tab audio capture",
  "Personal glossary",
  SUPPORTED_LANGUAGES_FEATURE,
];

/** Customer-facing plan keys (Platinum is not sold on the website). */
export type PricingPlanKey = "starter" | "basic" | "professional";

export type PricingPlanDefinition = {
  key: PricingPlanKey;
  name: string;
  priceLabel: string;
  priceAmount: number;
  monthlyHours: number;
  dailyHoursLabel: string;
  monthlyHoursLabel: string;
  tagline: string;
  highlight: boolean;
  features: readonly string[];
};

export const PRICING_COMPARISON_ROWS: readonly {
  label: string;
  starter: string;
  basic: string;
  professional: string;
}[] = [
  { label: "Best for", starter: "A few sessions a week", basic: "Regular interpreting days", professional: "Full-time practice" },
  { label: "Real-time transcription", starter: "Yes", basic: "Yes", professional: "Yes" },
  { label: "Real-time translation", starter: "Yes", basic: "Yes", professional: "Yes" },
  { label: "Daily platform time", starter: "3 hours", basic: "5 hours", professional: "Unlimited" },
  { label: "Hours per month", starter: "90 hours", basic: "150 hours", professional: "Unlimited" },
  { label: "OPI and VRI workflows", starter: "Included", basic: "Included", professional: "Included" },
  { label: "Speaker separation", starter: "Yes", basic: "Yes", professional: "Yes" },
  { label: "Personal glossary", starter: "Yes", basic: "Yes", professional: "Yes" },
];

export const PRICING_PLANS: readonly PricingPlanDefinition[] = [
  {
    key: "starter",
    name: "Starter",
    priceLabel: "$35",
    priceAmount: 35,
    monthlyHours: 90,
    dailyHoursLabel: "3 hours per day",
    monthlyHoursLabel: "90 hours per month",
    tagline: "For interpreters who work a few sessions a week.",
    highlight: true,
    features: [
      "Up to 3 hours of interpreting per day",
      "90 hours per month",
      "Real-time translation",
      SUPPORTED_LANGUAGES_FEATURE,
    ],
  },
  {
    key: "basic",
    name: "Basic",
    priceLabel: "$59",
    priceAmount: 59,
    monthlyHours: 150,
    dailyHoursLabel: "5 hours per day",
    monthlyHoursLabel: "150 hours per month",
    tagline: "For longer days and a steadier calendar.",
    highlight: false,
    features: [
      "Up to 5 hours of interpreting per day",
      "150 hours per month",
      "Real-time translation",
      SUPPORTED_LANGUAGES_FEATURE,
    ],
  },
  {
    key: "professional",
    name: "Professional",
    priceLabel: "$99",
    priceAmount: 99,
    monthlyHours: 360,
    dailyHoursLabel: "Unlimited",
    monthlyHoursLabel: "Unlimited",
    tagline: "For interpreters working full days.",
    highlight: false,
    features: [
      "Unlimited interpreting hours",
      "Built for daily professional use",
      "Real-time translation",
      SUPPORTED_LANGUAGES_FEATURE,
    ],
  },
];

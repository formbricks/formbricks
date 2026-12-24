import { renderDockerCompose } from "./__mocks__/formbricks-script-setup";
import { describe, expect } from "vitest";
import { dockerComposeTest, getRenderedServiceEnvironment } from "./formbricks-script-helpers";

describe("Production Compose Hub enrichment", () => {
  const enrichment = {
    SENTIMENT_PROVIDER: "google",
    SENTIMENT_MODEL: "sentiment-model",
    SENTIMENT_PROVIDER_API_KEY: "fixture-sentiment",
    SENTIMENT_BASE_URL: "https://sentiment.example.org/v1",
    SENTIMENT_GOOGLE_CLOUD_PROJECT: "sentiment-project",
    SENTIMENT_GOOGLE_CLOUD_LOCATION: "us-east1",
    EMOTIONS_PROVIDER: "openai",
    EMOTIONS_MODEL: "emotions-model",
    EMOTIONS_PROVIDER_API_KEY: "fixture-emotions",
    EMOTIONS_BASE_URL: "https://emotions.example.org/v1",
    EMOTIONS_GOOGLE_CLOUD_PROJECT: "emotions-project",
    EMOTIONS_GOOGLE_CLOUD_LOCATION: "us-west1",
    TRANSLATION_PROVIDER: "google-gemini",
    TRANSLATION_MODEL: "translation-model",
    TRANSLATION_PROVIDER_API_KEY: "fixture-translation",
    TRANSLATION_DEFAULT_LANGUAGE: "de-DE",
    TRANSLATION_BASE_URL: "https://translation.example.org/v1",
    TRANSLATION_GOOGLE_CLOUD_PROJECT: "translation-project",
    TRANSLATION_GOOGLE_CLOUD_LOCATION: "us-central1",
    EMBEDDING_PROVIDER: "openai-compatible",
    EMBEDDING_MODEL: "embedding-model",
    EMBEDDING_PROVIDER_API_KEY: "fixture-embedding",
    EMBEDDING_BASE_URL: "https://embedding.example.org/v1",
    EMBEDDING_MAX_CONCURRENT: "7",
    EMBEDDING_MAX_ATTEMPTS: "4",
    EMBEDDING_NORMALIZE: "true",
    EMBEDDING_GOOGLE_CLOUD_PROJECT: "embedding-project",
    EMBEDDING_GOOGLE_CLOUD_LOCATION: "europe-west1",
  };

  dockerComposeTest("passes the same enrichment settings from .env to the Hub API and worker", () => {
    const env = Object.entries(enrichment).map(([key, value]) => `${key}=${value}`);
    const config = renderDockerCompose(["POSTGRES_PASSWORD=fixture", ...env].join("\n"));

    for (const service of ["hub", "hub-worker"]) {
      expect(getRenderedServiceEnvironment(config, service)).toMatchObject(enrichment);
    }

    for (const service of ["formbricks", "formbricks-migrate", "authzed-ops"]) {
      expect(getRenderedServiceEnvironment(config, service)).toMatchObject({
        SENTIMENT_PROVIDER_API_KEY: "",
        EMOTIONS_PROVIDER_API_KEY: "",
        TRANSLATION_PROVIDER_API_KEY: "",
        EMBEDDING_PROVIDER_API_KEY: "",
      });
    }
  });

  dockerComposeTest("leaves Hub enrichment and embedding defaults untouched without configuration", () => {
    const config = renderDockerCompose("POSTGRES_PASSWORD=fixture");
    for (const service of ["hub", "hub-worker"]) {
      const environment = getRenderedServiceEnvironment(config, service);
      for (const key of Object.keys(enrichment)) {
        expect(environment[key] ?? undefined, `${service}.${key}`).toBeUndefined();
      }
    }
  });
});

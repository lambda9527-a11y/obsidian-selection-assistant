import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	ANTHROPIC_ENDPOINT,
	ConfigError,
	DEFAULT_CLAUDE_MODEL,
	normalizeEndpoint,
	resolveConnection,
	resolveEndpoint,
	resolveVisionConnection,
} from "../src/connection.ts";

describe("normalizeEndpoint", () => {
	it("trims whitespace, trailing slashes, and API path suffixes per format", () => {
		assert.equal(normalizeEndpoint("openai", "  http://127.0.0.1:8318/v1/chat/completions/// "), "http://127.0.0.1:8318/v1");
		assert.equal(normalizeEndpoint("openai", "https://api.openai.com/v1/"), "https://api.openai.com/v1");
		assert.equal(normalizeEndpoint("anthropic", " https://api.anthropic.com/v1/messages/ "), "https://api.anthropic.com");
		assert.equal(normalizeEndpoint("anthropic", "https://api.anthropic.com/v1"), "https://api.anthropic.com");
	});
});

describe("resolveEndpoint", () => {
	it("allows loopback http:// endpoints with an API key", () => {
		for (const url of [
			"http://127.0.0.1:8318/v1",
			"http://localhost:8318/v1",
			"http://sub.localhost:8318/v1",
			"http://[::1]:8318/v1",
		]) {
			const ep = resolveEndpoint({ apiFormat: "openai", endpoint: url }, { anthropic: null, custom: "sk-local" });
			assert.equal(ep.apiKey, "sk-local");
			assert.equal(ep.official, false);
		}
	});

	it("rejects remote plaintext http:// endpoints when an API key is configured", () => {
		assert.throws(
			() => resolveEndpoint({ apiFormat: "openai", endpoint: "http://api.example.com/v1" }, { anthropic: null, custom: "sk-remote" }),
			ConfigError,
		);
	});

	it("allows remote http:// without an API key and remote https:// with an API key", () => {
		const noKey = resolveEndpoint({ apiFormat: "openai", endpoint: "http://api.example.com/v1" }, { anthropic: null, custom: null });
		assert.equal(noKey.apiKey, null);

		const httpsEp = resolveEndpoint(
			{ apiFormat: "openai", endpoint: "https://api.example.com/v1" },
			{ anthropic: null, custom: "sk-https" },
		);
		assert.equal(httpsEp.endpoint, "https://api.example.com/v1");
		assert.equal(httpsEp.apiKey, "sk-https");
	});

	it("rejects query strings, hash fragments, non-http protocols, and invalid URLs", () => {
		for (const bad of [
			"https://api.example.com/v1?foo=bar",
			"https://api.example.com/v1#section",
			"ftp://api.example.com/v1",
			"not-a-valid-url",
			"",
		]) {
			assert.throws(() => resolveEndpoint({ apiFormat: "openai", endpoint: bad }, { anthropic: null, custom: null }), ConfigError);
		}
	});

	it("requires anthropic key for official Anthropic endpoint and defaults empty anthropic endpoint to official", () => {
		assert.throws(
			() => resolveEndpoint({ apiFormat: "anthropic", endpoint: "" }, { anthropic: null, custom: "sk-custom" }),
			ConfigError,
		);

		const ep = resolveEndpoint(
			{ apiFormat: "anthropic", endpoint: "https://api.anthropic.com/v1/messages" },
			{ anthropic: "sk-ant-123", custom: null },
		);
		assert.equal(ep.endpoint, ANTHROPIC_ENDPOINT);
		assert.equal(ep.official, true);
		assert.equal(ep.apiKey, "sk-ant-123");
	});

	it("uses custom key for non-official Anthropic-format loopback proxies", () => {
		const ep = resolveEndpoint(
			{ apiFormat: "anthropic", endpoint: "http://127.0.0.1:8318/v1" },
			{ anthropic: null, custom: "sk-proxy" },
		);
		assert.equal(ep.official, false);
		assert.equal(ep.apiKey, "sk-proxy");
	});
});

describe("resolveConnection", () => {
	it("defaults OpenAI reasoningEffort to 'none' and omits it when 'default'", () => {
		const base = {
			apiFormat: "openai" as const,
			endpoint: "http://127.0.0.1:8318/v1",
			model: "gpt-4o-mini",
			maxTokens: 0,
		};
		const keys = { anthropic: null, custom: "sk-local" };

		const defaulted = resolveConnection(base, keys);
		assert.equal(defaulted.reasoningEffort, "none");
		assert.equal(defaulted.maxTokens, undefined);

		const low = resolveConnection({ ...base, reasoningEffort: "low", maxTokens: 512.8 }, keys);
		assert.equal(low.reasoningEffort, "low");
		assert.equal(low.maxTokens, 512);

		const serverDefault = resolveConnection({ ...base, reasoningEffort: "default" }, keys);
		assert.equal("reasoningEffort" in serverDefault, false);
		assert.equal(serverDefault.reasoningEffort, undefined);
	});

	it("omits reasoningEffort for Anthropic connections and defaults official model", () => {
		const conn = resolveConnection(
			{
				apiFormat: "anthropic",
				endpoint: "",
				model: "   ",
				maxTokens: 1024,
				reasoningEffort: "low",
			},
			{ anthropic: "sk-ant", custom: null },
		);
		assert.equal(conn.model, DEFAULT_CLAUDE_MODEL);
		assert.equal(conn.maxTokens, 1024);
		assert.equal("reasoningEffort" in conn, false);
	});

	it("throws ConfigError when model is empty for non-official endpoints", () => {
		assert.throws(
			() =>
				resolveConnection(
					{ apiFormat: "openai", endpoint: "http://127.0.0.1:8318/v1", model: "  ", maxTokens: 0 },
					{ anthropic: null, custom: "sk-local" },
				),
			ConfigError,
		);
	});
});

describe("resolveVisionConnection", () => {
	const baseSettings = {
		apiFormat: "openai" as const,
		endpoint: "http://127.0.0.1:8318/v1",
		model: "gpt-4o-mini",
		maxTokens: 2048,
		reasoningEffort: "low" as const,
		screenshotVisionUseMain: true,
		screenshotVisionApiFormat: "openai" as const,
		screenshotVisionEndpoint: "",
		screenshotVisionModel: "",
	};

	it("reuses main connection and strips reasoningEffort when screenshotVisionUseMain is true", () => {
		const conn = resolveVisionConnection(baseSettings, {
			anthropic: null,
			custom: "sk-main",
			vision: "sk-vision-ignored",
		});
		assert.equal(conn.format, "openai");
		assert.equal(conn.endpoint, "http://127.0.0.1:8318/v1");
		assert.equal(conn.apiKey, "sk-main");
		assert.equal(conn.model, "gpt-4o-mini");
		assert.equal(conn.maxTokens, 2048);
		assert.equal("reasoningEffort" in conn, false);
		assert.equal(conn.reasoningEffort, undefined);
	});

	it("resolves independent OpenAI vision profile with keys.vision and omits reasoningEffort", () => {
		const conn = resolveVisionConnection(
			{
				...baseSettings,
				screenshotVisionUseMain: false,
				screenshotVisionApiFormat: "openai",
				screenshotVisionEndpoint: "https://vision.example.com/v1/chat/completions/",
				screenshotVisionModel: "qwen2.5-vl-72b",
			},
			{
				anthropic: "sk-ant-main",
				custom: "sk-main",
				vision: "sk-vision-secret",
			},
		);
		assert.equal(conn.format, "openai");
		assert.equal(conn.endpoint, "https://vision.example.com/v1");
		assert.equal(conn.official, false);
		assert.equal(conn.apiKey, "sk-vision-secret");
		assert.equal(conn.model, "qwen2.5-vl-72b");
		assert.equal(conn.maxTokens, 2048);
		assert.equal("reasoningEffort" in conn, false);
	});

	it("resolves independent Anthropic official vision profile and defaults official model", () => {
		const conn = resolveVisionConnection(
			{
				...baseSettings,
				screenshotVisionUseMain: false,
				screenshotVisionApiFormat: "anthropic",
				screenshotVisionEndpoint: "",
				screenshotVisionModel: "",
			},
			{
				anthropic: null,
				custom: "sk-main",
				vision: "sk-ant-vision",
			},
		);
		assert.equal(conn.format, "anthropic");
		assert.equal(conn.endpoint, ANTHROPIC_ENDPOINT);
		assert.equal(conn.official, true);
		assert.equal(conn.apiKey, "sk-ant-vision");
		assert.equal(conn.model, DEFAULT_CLAUDE_MODEL);
		assert.equal("reasoningEffort" in conn, false);
	});

	it("throws clear ConfigError mentioning 视觉模型 when independent vision endpoint, model, key, or scheme is invalid", () => {
		// Missing OpenAI endpoint
		assert.throws(
			() =>
				resolveVisionConnection(
					{
						...baseSettings,
						screenshotVisionUseMain: false,
						screenshotVisionApiFormat: "openai",
						screenshotVisionEndpoint: "   ",
						screenshotVisionModel: "gpt-4o",
					},
					{ anthropic: null, custom: "sk-main", vision: "sk-v" },
				),
			(err: unknown) => err instanceof ConfigError && /视觉模型/.test(err.message),
		);

		// Missing model for non-official endpoint
		assert.throws(
			() =>
				resolveVisionConnection(
					{
						...baseSettings,
						screenshotVisionUseMain: false,
						screenshotVisionApiFormat: "openai",
						screenshotVisionEndpoint: "https://vision.example.com/v1",
						screenshotVisionModel: "  ",
					},
					{ anthropic: null, custom: "sk-main", vision: "sk-v" },
				),
			(err: unknown) => err instanceof ConfigError && /视觉模型/.test(err.message),
		);

		// Missing key for official Anthropic vision endpoint
		assert.throws(
			() =>
				resolveVisionConnection(
					{
						...baseSettings,
						screenshotVisionUseMain: false,
						screenshotVisionApiFormat: "anthropic",
						screenshotVisionEndpoint: "",
						screenshotVisionModel: "claude-sonnet-4-6",
					},
					{ anthropic: "sk-main-should-not-leak", custom: null, vision: null },
				),
			(err: unknown) => err instanceof ConfigError && /视觉模型/.test(err.message),
		);

		// Remote plaintext http:// with vision key rejected
		assert.throws(
			() =>
				resolveVisionConnection(
					{
						...baseSettings,
						screenshotVisionUseMain: false,
						screenshotVisionApiFormat: "openai",
						screenshotVisionEndpoint: "http://remote.example.com/v1",
						screenshotVisionModel: "gpt-4o",
					},
					{ anthropic: null, custom: null, vision: "sk-v" },
				),
			(err: unknown) => err instanceof ConfigError && /视觉模型/.test(err.message),
		);
	});
});

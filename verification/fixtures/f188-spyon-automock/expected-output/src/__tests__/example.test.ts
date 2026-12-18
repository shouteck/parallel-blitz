import { expect, it, vi } from "vitest";
import { RestClient } from "@utils/restClient";

vi.mock("@utils/restClient");

it("creates a card token", async () => {
  const spyFetch = vi.mocked(RestClient.fetch);

  expect(spyFetch).toHaveBeenCalledWith("/v1/card_tokens", expect.any(Object));
});

it("keeps chained mock configuration", () => {
  vi.mocked(RestClient.fetch).mockResolvedValue({ id: "tok" });
});

import { expect, it, vi } from "vitest";
import { RestClient } from "@src/utils/restClient";
import { OtherRestClient } from "@src/utils/otherRestClient";

vi.mock("@utils/restClient");
vi.mock("@otherUtils/otherRestClient");

it("matches the same module through aliases", () => {
  const spyFetch = vi.mocked(RestClient.fetch);

  expect(spyFetch).toHaveBeenCalled();
});

it("keeps aliases that resolve to different files", () => {
  const spyOtherFetch = vi.spyOn(OtherRestClient, "fetch");

  expect(spyOtherFetch).toHaveBeenCalled();
});

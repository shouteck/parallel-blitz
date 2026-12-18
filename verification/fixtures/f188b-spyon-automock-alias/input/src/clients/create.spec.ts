import { RestClient } from "@src/utils/restClient";
import { OtherRestClient } from "@src/utils/otherRestClient";

jest.mock("@utils/restClient");
jest.mock("@otherUtils/otherRestClient");

it("matches the same module through aliases", () => {
  const spyFetch = jest.spyOn(RestClient, "fetch");

  expect(spyFetch).toHaveBeenCalled();
});

it("keeps aliases that resolve to different files", () => {
  const spyOtherFetch = jest.spyOn(OtherRestClient, "fetch");

  expect(spyOtherFetch).toHaveBeenCalled();
});

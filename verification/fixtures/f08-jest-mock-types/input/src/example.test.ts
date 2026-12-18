function getUser(id: number) {
  return { id };
}

const mockGetUser = jest.fn(getUser);
const byType = mockGetUser as jest.MockedFunction<typeof getUser>;
const standalone: jest.Mock = jest.fn();

test("typed mocks", () => {
  jest.mocked(mockGetUser).mockReturnValue({ id: 2 });
  standalone.mockReturnValue("ok");

  expect(byType(1)).toEqual({ id: 2 });
});

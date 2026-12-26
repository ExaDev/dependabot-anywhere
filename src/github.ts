import { z } from "zod";

export class GitHubError extends Error {
  override name = "GitHubError";
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** A client for one repository's part of GitHub's REST API. */
export class GitHub {
  readonly repository: string;
  readonly #token: string;

  constructor(repository: string, token: string) {
    this.repository = repository;
    this.#token = token;
  }

  async #fetch(method: string, url: string, body?: unknown): Promise<Response> {
    const response = await fetch(url, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.#token}`,
        "user-agent": "dependabot-anywhere",
        "x-github-api-version": "2022-11-28",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const { message } = z
        .object({ message: z.string() })
        .catch({ message: response.statusText })
        .parse(await response.json().catch(() => undefined));
      const path = new URL(url).pathname;
      throw new GitHubError(`${method} ${path}: ${response.status} ${message}`, response.status);
    }
    return response;
  }

  #url(path: string): string {
    return `https://api.github.com/repos/${this.repository}${path}`;
  }

  /** Makes a request whose response is not needed. */
  async send(
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<void> {
    await this.#fetch(method, this.#url(path), body);
  }

  async request<T extends z.ZodType>(
    schema: T,
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: unknown,
  ): Promise<z.infer<T>> {
    const response = await this.#fetch(method, this.#url(path), body);
    return schema.parse(await response.json());
  }

  /** Reads every page of a list. */
  async list<T extends z.ZodType>(schema: T, path: string): Promise<z.infer<T>[]> {
    const items: z.infer<T>[] = [];
    let url: string | undefined = this.#url(path);
    while (url !== undefined) {
      const response = await this.#fetch("GET", url);
      items.push(...z.array(schema).parse(await response.json()));
      url = /<([^>]+)>; rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
    }
    return items;
  }
}

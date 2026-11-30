import { addDomain, authenticate, listDomains, route } from "@checkout-studio/api"
import { Errors } from "@checkout-studio/utils"
import { z } from "zod"

/**
 * The hostnames a project serves its checkouts from.
 *
 * docs/api-spec.md § Domains. `POST` adds one and answers with the DNS
 * record to create, which is the only thing a merchant can act on — a
 * domain with no record to create is a row they cannot do anything with.
 *
 * The plan's limit is enforced in the service, so a refusal arrives here
 * as the error the entitlement raised and keeps its own status. Catching
 * it to say something friendlier would be this route inventing a second
 * answer to a question billing already answers everywhere else.
 */

function projectOf(params: Record<string, string>): string {
  const projectId = params["projectId"]

  if (projectId === undefined || projectId === "") throw Errors.resource.notFound("Project")

  return projectId
}

export const GET = route(
  {
    authenticate,
    rateLimit: { scope: "domains.list", limit: 600, windowSeconds: 60 * 60 },
  },
  async ({ params, userId }) => ({
    domains: await listDomains({ userId, projectId: projectOf(params) }),
  }),
)

export const POST = route(
  {
    authenticate,
    rateLimit: { scope: "domains.add", limit: 30, windowSeconds: 60 * 60 },
    body: z.object({ hostname: z.string() }),
  },
  async ({ body, params, userId }) => {
    const result = await addDomain({ userId, projectId: projectOf(params) }, body.hostname)

    if (result.ok) return { domain: result.domain, record: result.record }

    /*
     * Both land on the hostname field: one is about what was typed and
     * the other about the name itself being spoken for. A banner would
     * send somebody looking for the problem somewhere other than the box
     * they filled in.
     */
    throw Errors.validation.invalidInput([
      {
        path: "hostname",
        code: result.reason,
        message:
          result.reason === "invalid"
            ? result.message
            : "That domain is already in use. If it is yours, remove it from the other project first.",
      },
    ])
  },
)

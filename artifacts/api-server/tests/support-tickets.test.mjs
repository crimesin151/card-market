import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { pool } from "@workspace/db";
import app from "../src/app.ts";

const memberToken = "m".repeat(64);
const otherMemberToken = "o".repeat(64);
const adminToken = "a".repeat(64);
const sessionHash = (token) =>
  createHash("sha256").update(token).digest("hex");
const now = new Date("2026-10-01T12:00:00.000Z");

let server;
let apiUrl;

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  apiUrl = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (server?.listening) {
    server.close();
    await once(server, "close");
  }
  await pool.end();
});

function setupSupportDatabase(t) {
  const users = new Map([
    [sessionHash(memberToken), {
      id: "customer-1",
      username: "Test Customer",
      email: "customer@example.test",
      created_at: now,
      is_seller: false,
      is_admin: false,
    }],
    [sessionHash(otherMemberToken), {
      id: "customer-2",
      username: "Other Customer",
      email: "other@example.test",
      created_at: now,
      is_seller: false,
      is_admin: false,
    }],
    [sessionHash(adminToken), {
      id: "admin-1",
      username: "Test Admin",
      email: "admin@example.test",
      created_at: now,
      is_seller: false,
      is_admin: true,
    }],
  ]);
  const tickets = new Map();
  const messages = [];
  let ticketSequence = 0;
  let messageSequence = 0;
  const userById = new Map([...users.values()].map((user) => [user.id, user]));

  const makeMessage = (ticketId, senderId, senderRole, body) => {
    const sender = userById.get(senderId);
    const message = {
      id: `message-${++messageSequence}`,
      ticket_id: ticketId,
      sender_id: senderId,
      sender_role: senderRole,
      sender_name: sender.username,
      body,
      created_at: new Date(now.getTime() + messageSequence * 1000),
    };
    messages.push(message);
    return message;
  };
  const summary = (ticket, includeCustomer) => {
    const ticketMessages = messages.filter((message) => message.ticket_id === ticket.id);
    const lastMessage = ticketMessages.at(-1);
    return {
      id: ticket.id,
      subject: ticket.subject,
      status: ticket.status,
      created_at: ticket.created_at,
      updated_at: ticket.updated_at,
      last_message_preview: lastMessage?.body ?? "",
      last_message_at: lastMessage?.created_at ?? ticket.updated_at,
      message_count: ticketMessages.length,
      ...(includeCustomer ? {
        customer_id: ticket.customer_id,
        customer_name: userById.get(ticket.customer_id).username,
        customer_email: userById.get(ticket.customer_id).email,
      } : {}),
    };
  };

  t.mock.method(pool, "query", async (sql, values = []) => {
    const statement = String(sql).trim();
    if (statement.includes("FROM auth_sessions s")) {
      const user = users.get(values[0]);
      return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
    }
    if (statement.includes("FROM support_tickets t") && statement.includes("last_message.body")) {
      const isAdminQueue = statement.includes("u.id AS customer_id");
      const customerId = values[0];
      const selected = [...tickets.values()]
        .filter((ticket) => isAdminQueue || ticket.customer_id === customerId)
        .filter((ticket) => !isAdminQueue || values[0] === "ALL" || ticket.status === values[0])
        .map((ticket) => summary(ticket, isAdminQueue));
      return { rows: selected, rowCount: selected.length };
    }
    if (statement.includes("FROM support_tickets t") && statement.includes("WHERE t.id = $1")) {
      const ticket = tickets.get(values[0]);
      if (!ticket) return { rows: [], rowCount: 0 };
      return {
        rows: [{
          id: ticket.id,
          subject: ticket.subject,
          status: ticket.status,
          created_at: ticket.created_at,
          updated_at: ticket.updated_at,
          customer_id: ticket.customer_id,
          customer_name: userById.get(ticket.customer_id).username,
          customer_email: userById.get(ticket.customer_id).email,
        }],
        rowCount: 1,
      };
    }
    if (statement.includes("FROM support_tickets") && statement.includes("customer_id = $2")) {
      const ticket = tickets.get(values[0]);
      const found = ticket?.customer_id === values[1];
      return { rows: found ? [ticket] : [], rowCount: found ? 1 : 0 };
    }
    if (statement.includes("FROM support_ticket_messages m")) {
      const ticketMessages = messages
        .filter((message) => message.ticket_id === values[0])
        .map((message) => ({
          id: message.id,
          sender_role: message.sender_role,
          sender_name: message.sender_name,
          body: message.body,
          created_at: message.created_at,
        }));
      return { rows: ticketMessages, rowCount: ticketMessages.length };
    }
    throw new Error(`Unexpected support-ticket SQL: ${statement}`);
  });

  const client = {
    async query(sql, values = []) {
      const statement = String(sql).trim();
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) {
        return { rows: [], rowCount: null };
      }
      if (statement.startsWith("INSERT INTO support_tickets")) {
        const ticket = {
          id: `ticket-${++ticketSequence}`,
          customer_id: values[0],
          subject: values[1],
          status: "OPEN",
          created_at: now,
          updated_at: now,
        };
        tickets.set(ticket.id, ticket);
        return { rows: [ticket], rowCount: 1 };
      }
      if (statement.startsWith("INSERT INTO support_ticket_messages")) {
        const message = makeMessage(values[0], values[1], "CUSTOMER", values[2]);
        return { rows: [message], rowCount: 1 };
      }
      if (statement.startsWith("WITH updated AS")) {
        const ticket = tickets.get(values[0]);
        const role = statement.includes("'ADMIN'") ? "ADMIN" : "CUSTOMER";
        const sender = userById.get(values[1]);
        if (!ticket || (role === "CUSTOMER" && ticket.customer_id !== sender.id)) {
          return { rows: [], rowCount: 0 };
        }
        ticket.status = role === "ADMIN" ? "WAITING_CUSTOMER" : "OPEN";
        ticket.updated_at = new Date(now.getTime() + (messages.length + 1) * 1000);
        const message = makeMessage(ticket.id, sender.id, role, values[2]);
        return { rows: [message], rowCount: 1 };
      }
      throw new Error(`Unexpected support-ticket transaction SQL: ${statement}`);
    },
    release() {},
  };
  t.mock.method(pool, "connect", async () => client);
}

function request(path, token, options = {}) {
  return fetch(`${apiUrl}${path}`, {
    ...options,
    headers: {
      ...(token ? { Cookie: `card_market_${token === adminToken ? "admin" : "member"}_session=${token}` } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
}

test("customers can open private tickets and admins can reply in the same thread", async (t) => {
  setupSupportDatabase(t);

  const unauthorized = await request("/tickets", null);
  assert.equal(unauthorized.status, 401);

  const createdResponse = await request("/tickets", memberToken, {
    method: "POST",
    body: JSON.stringify({
      subject: "Deposit question",
      message: "My deposit has not appeared yet.",
    }),
  });
  assert.equal(createdResponse.status, 201);
  const created = await createdResponse.json();
  assert.equal(created.subject, "Deposit question");
  assert.equal(created.messages[0].senderRole, "CUSTOMER");
  assert.equal(created.messages[0].senderName, "Test Customer");

  const customerListResponse = await request("/tickets", memberToken);
  const customerList = await customerListResponse.json();
  assert.equal(customerList.tickets.length, 1);
  assert.equal(customerList.tickets[0].messageCount, 1);

  const privateTicketResponse = await request(`/tickets/${created.id}`, otherMemberToken);
  assert.equal(privateTicketResponse.status, 404);

  const adminQueueResponse = await request("/admin/tickets", adminToken);
  assert.equal(adminQueueResponse.status, 200);
  const adminQueue = await adminQueueResponse.json();
  assert.equal(adminQueue.tickets[0].customer.email, "customer@example.test");

  const adminThreadResponse = await request(`/admin/tickets/${created.id}`, adminToken);
  assert.equal(adminThreadResponse.status, 200);
  const adminThread = await adminThreadResponse.json();
  assert.equal(adminThread.messages[0].body, "My deposit has not appeared yet.");

  const adminReplyResponse = await request(`/admin/tickets/${created.id}/messages`, adminToken, {
    method: "POST",
    body: JSON.stringify({ message: "I will check the deposit record for you." }),
  });
  assert.equal(adminReplyResponse.status, 201);
  assert.equal((await adminReplyResponse.json()).senderRole, "ADMIN");

  const customerThreadResponse = await request(`/tickets/${created.id}`, memberToken);
  const customerThread = await customerThreadResponse.json();
  assert.equal(customerThread.status, "WAITING_CUSTOMER");
  assert.equal(customerThread.messages.length, 2);
  assert.equal(customerThread.messages[1].senderName, "Test Admin");

  const customerReplyResponse = await request(`/tickets/${created.id}/messages`, memberToken, {
    method: "POST",
    body: JSON.stringify({ message: "Thank you, I will wait for an update." }),
  });
  assert.equal(customerReplyResponse.status, 201);

  const updatedThreadResponse = await request(`/admin/tickets/${created.id}`, adminToken);
  const updatedThread = await updatedThreadResponse.json();
  assert.equal(updatedThread.status, "OPEN");
  assert.equal(updatedThread.messages.length, 3);
});
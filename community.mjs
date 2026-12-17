import { currentMember, sendSignInLink, finishSignIn, validSignInToken, signOut } from "./community-auth.mjs";

// Selected issue labels from DemocracyLab's Tag_definitions.csv at 73b4d3e.
// See third-party/DemocracyLab-LICENSE.
const subjects = {
  "civic-infrastructure": "Civic Infrastructure",
  education: "Education",
  environment: "Environment",
  "health-care": "Health Care",
  homelessness: "Homelessness",
  housing: "Housing Policies",
  transportation: "Transportation",
  "other-issue": "Other",
};
const types = { idea: "Idea", "one-time": "One-Time Project", ongoing: "Ongoing Project" };
const statuses = { proposed: "Proposed", active: "Active", completed: "Completed" };
const uuid = /^[a-f0-9-]{36}$/;
const pageSize = 24;

function escape(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function linkToProject(id) { return `/projects/${id}`; }
function linkToMember(id) { return `/members/${id}`; }

function secureUrl(value) {
  if (!value || value.length > 800) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

function field(form, name) {
  return (form.get(name) ?? "").trim();
}

function textField(name, label, max, value = "", options = {}) {
  const required = options.required ? " required" : "";
  const input = options.multiline
    ? `<textarea name="${name}" id="${name}" maxlength="${max}" rows="4"${required}>${escape(value)}</textarea>`
    : `<input name="${name}" id="${name}" maxlength="${max}" type="${options.type ?? "text"}" value="${escape(value)}"${required}${options.type === "email" ? ' autocomplete="email"' : ""}>`;
  return `<label for="${name}">${label}</label>${input}`;
}

function selectField(name, label, values, selected = "", all = false) {
  const options = Object.entries(values).map(([value, title]) =>
    `<option value="${value}"${selected === value ? " selected" : ""}>${title}</option>`).join("");
  return `<label for="${name}">${label}<select id="${name}" name="${name}"${all ? "" : " required"}>${all ? '<option value="">All</option>' : '<option value="">Choose One</option>'}${options}</select></label>`;
}

function button(text) { return `<button class="btn" type="submit">${text}</button>`; }
function buttonLink(href, text) { return `<a class="btn" href="${href}">${text}</a>`; }
function action(path, intent, text) {
  return `<form class="community-action" action="${path}" method="post"><input type="hidden" name="intent" value="${intent}">${button(text)}</form>`;
}

function render(title, body, member, status = 200) {
  const account = member
    ? `<a href="/projects/account">My Profile</a>${member.isAdmin ? '<a href="/projects/review">Review Projects</a>' : ""}`
    : '<a href="/projects/sign-in">Sign In</a>';
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)} | Build for Boston</title><link rel="icon" href="/mark.svg"><link rel="stylesheet" href="/style.css"></head>
<body><header><a class="brand" href="/"><img width="43" height="43" src="/mark.svg" alt="">Build for Boston</a>
<nav aria-label="Main Navigation"><a href="/#how">How It Works</a><a href="/projects">Projects</a><a href="/faq">FAQ</a></nav><a class="btn" href="/#join">Get Club Updates</a></header>
<main class="community"><nav class="community-nav" aria-label="Project Navigation"><a href="/projects">Browse Projects</a>${account}</nav>
<h1 class="section-title">${escape(title)}</h1>${body}</main>
<footer><a class="brand" href="/"><img width="36" height="36" src="/mark.svg" alt="">Build for Boston</a><a href="mailto:admin@buildforboston.com">admin@buildforboston.com</a></footer></body></html>`, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self' https:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function redirect(path, cookie) {
  const headers = { Location: path, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (cookie) headers["Set-Cookie"] = cookie;
  return new Response(null, { status: 303, headers });
}

function error(title, message, member, status) {
  return render(title, `<p>${escape(message)}</p><p><a href="/projects">Return to Projects</a></p>`, member, status);
}

function projectCards(projects, empty) {
  if (!projects.length) return `<p class="community-empty">${empty}</p>`;
  return `<ul class="project-cards">${projects.map(project => `<li>
    <p class="project-meta">${subjects[project.subject]} · ${types[project.type]} · ${statuses[project.status]}</p>
    <h2><a href="${linkToProject(project.id)}">${escape(project.name)}</a></h2>
    <p>${escape(project.description)}</p>
  </li>`).join("")}</ul>`;
}

async function directory(db, url, member) {
  const filters = [
    ["subject", subjects], ["type", types], ["status", statuses],
  ];
  const clauses = ["moderation = 'approved'"];
  const params = [];
  for (const [name, options] of filters) {
    const value = url.searchParams.get(name);
    if (Object.hasOwn(options, value)) {
      clauses.push(`${name} = ?`);
      params.push(value);
    }
  }
  const page = Math.min(1000, Math.max(1, parseInt(url.searchParams.get("page"), 10) || 1));
  const { results } = await db.prepare(`SELECT id, name, description, subject, type, status FROM projects
    WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...params, pageSize + 1, (page - 1) * pageSize).all();
  function pageHref(number) {
    const query = new URLSearchParams(url.searchParams);
    query.set("page", number);
    return `/projects?${escape(query.toString())}`;
  }
  const empty = params.length || page > 1 ? "No Projects Match These Filters." : "No projects have been published yet.";
  const proposal = member ? "/projects/new" : "/projects/sign-in";
  return render("Community Projects", `
    <p class="community-intro">See what club members are making for Greater Boston. Bring an idea or volunteer on a project that interests you.</p>
    ${buttonLink(proposal, "Propose a Project")}
    <form class="project-filters" action="/projects" method="get">
      ${selectField("subject", "Subject Area", subjects, url.searchParams.get("subject"), true)}
      ${selectField("type", "Project Type", types, url.searchParams.get("type"), true)}
      ${selectField("status", "Status", statuses, url.searchParams.get("status"), true)}
      ${button("Apply Filters")} <a href="/projects">Clear Filters</a>
    </form>
    ${projectCards(results.slice(0, pageSize), empty)}
    <div class="community-actions">
      ${page > 1 ? buttonLink(pageHref(page - 1), "Previous Page") : ""}
      ${results.length > pageSize && page < 1000 ? buttonLink(pageHref(page + 1), "Next Page") : ""}
    </div>`, member);
}

function projectForm(member, values = {}, message = "") {
  if (!member.name) return redirect("/projects/account");
  return render("Propose a Project", `
    <p>Tell us what you’d like to make and who it could help. An organizer will review your proposal before it appears in the directory.</p>
    ${message ? `<p role="alert">${escape(message)}</p>` : ""}
    <form class="community-form" method="post">
      ${textField("name", "Project Name", 100, values.name, { required: true })}
      ${textField("description", "Description", 1000, values.description, { required: true, multiline: true })}
      ${textField("problem", "Problem or Opportunity", 600, values.problem, { required: true, multiline: true })}
      ${selectField("subject", "Subject Area", subjects, values.subject)}
      ${selectField("type", "Project Type", types, values.type)}
      ${textField("skills", "Skills or Interests", 240, values.skills)}
      ${textField("links", "Resource Links (One HTTPS Link per Line)", 4100, values.links, { multiline: true })}
      ${button("Submit for Review")}
    </form>`, member, message ? 400 : 200);
}

async function propose(db, member, form) {
  if (!member.name) return redirect("/projects/account");
  const values = Object.fromEntries(["name", "description", "problem", "subject", "type", "skills", "links"]
    .map(name => [name, field(form, name)]));
  const { name, description, problem, subject, type, skills } = values;
  const links = values.links.split(/\r?\n/).map(value => value.trim()).filter(Boolean).map(secureUrl);
  if (!name || name.length > 100 || !description || description.length > 1000 || !problem ||
      problem.length > 600 || skills.length > 240 || !Object.hasOwn(subjects, subject) ||
      !Object.hasOwn(types, type) || links.length > 5 || links.some(link => !link)) {
    return projectForm(member, values, "Check the required fields and enter up to five valid HTTPS links.");
  }

  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO projects (id, creator_id, name, description, problem, subject, type, skills, links, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, member.id, name, description, problem, subject, type, skills, JSON.stringify(links), Date.now()).run();
  return redirect(linkToProject(id));
}

async function loadProject(db, id) {
  return db.prepare(`SELECT projects.*, members.name AS creator_name FROM projects
    JOIN members ON members.id = creator_id WHERE projects.id = ?`).bind(id).first();
}

function canRead(project, member) {
  return project && (project.moderation === "approved" || member?.isAdmin || project.creator_id === member?.id);
}

function canManage(project, member) {
  return member && (member.isAdmin || project.creator_id === member.id);
}

async function projectPage(db, project, member) {
  const id = project.id;
  const path = linkToProject(id);
  const isPublic = project.moderation === "approved";
  const [people, posts, joined, followed] = isPublic ? await db.batch([
    db.prepare(`SELECT members.id, name FROM project_members JOIN members ON members.id = member_id
      WHERE project_id = ? AND name <> '' ORDER BY name LIMIT 100`).bind(id),
    db.prepare(`SELECT * FROM (
      SELECT project_posts.*, members.name, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY created_at DESC, project_posts.id DESC) AS position
      FROM project_posts JOIN members ON members.id = member_id WHERE project_id = ? AND hidden = 0
      ) WHERE position <= 30 ORDER BY created_at DESC, id DESC`).bind(id),
    db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND member_id = ?").bind(id, member?.id ?? ""),
    db.prepare("SELECT 1 FROM project_follows WHERE project_id = ? AND member_id = ?").bind(id, member?.id ?? ""),
  ]) : [{ results: [] }, { results: [] }, { results: [] }, { results: [] }];
  const isCreator = member?.id === project.creator_id;
  const isJoined = joined.results.length > 0;
  const isFollowing = followed.results.length > 0;
  const contributorLinks = people.results.filter(person => person.id !== project.creator_id)
    .map(person => `<li><a href="${linkToMember(person.id)}">${escape(person.name)}</a></li>`).join("");
  const resources = JSON.parse(project.links).map(secureUrl).filter(Boolean)
    .map(href => `<li><a rel="ugc noreferrer" href="${escape(href)}">${escape(href)}</a></li>`).join("");
  const review = project.moderation === "pending" ? "Waiting for an organizer to review this proposal."
    : "An organizer declined this proposal.";
  function feed(kind, title, canPost) {
    const entries = posts.results.filter(post => post.kind === kind);
    return `<section class="community-section"><h2>${title}</h2>${entries.length ?
      `<ol class="community-posts">${entries.map(post => `<li>
        <a href="${linkToMember(post.member_id)}">${escape(post.name)}</a>
        <p>${escape(post.body)}</p>
        ${member?.isAdmin || member?.id === post.member_id ? action(`${path}/posts/${post.id}`, "hide", "Remove Post") : ""}
      </li>`).join("")}</ol>` : "<p>No posts yet.</p>"}
      ${canPost ? `<form class="community-form" method="post" action="${path}">
        <input type="hidden" name="intent" value="${kind}">
        ${textField(kind, kind === "update" ? "New Update" : "New Message", 1500, "", { required: true, multiline: true })}
        ${button(kind === "update" ? "Post Update" : "Post Message")}
      </form>` : ""}</section>`;
  }

  return render(project.name, `
    <p class="project-meta">${subjects[project.subject]} · ${types[project.type]} · ${statuses[project.status]}</p>
    <p class="community-intro community-text">${escape(project.description)}</p>
    <p>Started by <a href="${linkToMember(project.creator_id)}">${escape(project.creator_name)}</a></p>
    ${isPublic ? `<div class="community-actions">${member?.name
      ? `${isCreator ? "" : action(path, isJoined ? "leave" : "join", isJoined ? "Leave Project" : "Join Project")}
         ${action(path, isFollowing ? "unfollow" : "follow", isFollowing ? "Unfollow Project" : "Follow Project")}`
      : buttonLink(member ? "/projects/account" : "/projects/sign-in", member ? "Complete Your Profile" : "Sign In to Join or Follow")}</div>`
      : `<p role="status">${review}</p>`}
    ${member?.isAdmin && project.moderation === "pending" ? `<div class="community-actions">${action(path, "approve", "Approve Project")}${action(path, "decline", "Decline Project")}</div>` : ""}
    ${isPublic && canManage(project, member) ? `<form class="community-actions" action="${path}" method="post">
      <input type="hidden" name="intent" value="status">${selectField("status", "Change Status", statuses, project.status)}${button("Save Status")}
    </form>` : ""}
    <section class="community-section"><h2>Problem or Opportunity</h2><p class="community-text">${escape(project.problem)}</p></section>
    ${project.skills ? `<section class="community-section"><h2>Skills and Interests</h2><p>${escape(project.skills)}</p></section>` : ""}
    ${contributorLinks ? `<section class="community-section"><h2>Contributors</h2><ul>${contributorLinks}</ul></section>` : ""}
    ${resources ? `<section class="community-section"><h2>Resources</h2><ul class="project-links">${resources}</ul></section>` : ""}
    ${isPublic ? feed("update", "Updates", canManage(project, member)) +
      feed("discussion", "Discussion", Boolean(member?.name && (isJoined || canManage(project, member)))) : ""}`, member);
}

async function manageProject(db, project, member, form) {
  const { id } = project;
  const intent = field(form, "intent");
  if (member.isAdmin && (intent === "approve" || intent === "decline")) {
    await db.prepare("UPDATE projects SET moderation = ? WHERE id = ? AND moderation = 'pending'")
      .bind(intent === "approve" ? "approved" : "declined", id).run();
    return redirect(linkToProject(id));
  }
  if (project.moderation !== "approved" || !member.name) {
    return error("Action Unavailable", "Complete your profile and choose a published project.", member, 403);
  }

  if (intent === "join" && project.creator_id !== member.id) {
    await db.prepare("INSERT OR IGNORE INTO project_members VALUES (?, ?)").bind(id, member.id).run();
  } else if (intent === "leave") {
    await db.prepare("DELETE FROM project_members WHERE project_id = ? AND member_id = ?").bind(id, member.id).run();
  } else if (intent === "follow") {
    await db.prepare("INSERT OR IGNORE INTO project_follows VALUES (?, ?)").bind(id, member.id).run();
  } else if (intent === "unfollow") {
    await db.prepare("DELETE FROM project_follows WHERE project_id = ? AND member_id = ?").bind(id, member.id).run();
  } else if (intent === "status" && canManage(project, member) && Object.hasOwn(statuses, field(form, "status"))) {
    await db.prepare("UPDATE projects SET status = ? WHERE id = ?").bind(field(form, "status"), id).run();
  } else if (intent === "discussion" || intent === "update") {
    const moderator = canManage(project, member);
    if (!moderator && (intent === "update" || !await db.prepare(
      "SELECT 1 FROM project_members WHERE project_id = ? AND member_id = ?",
    ).bind(id, member.id).first())) {
      return error("Action Unavailable", "Join this project to post in its discussion.", member, 403);
    }
    const body = field(form, intent);
    if (!body || body.length > 1500) return error("Check Your Post", "Enter between 1 and 1,500 characters.", member, 400);
    await db.prepare("INSERT INTO project_posts (id, project_id, member_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), id, member.id, intent, body, Date.now()).run();
  } else {
    return error("Action Unavailable", "This action isn't available.", member, 403);
  }
  return redirect(linkToProject(id));
}

async function memberPage(db, id, viewer) {
  const profile = await db.prepare("SELECT id, name, bio, interests, expertise, photo_url FROM members WHERE id = ? AND name <> ''").bind(id).first();
  if (!profile) return error("Member Not Found", "This profile is unavailable.", viewer, 404);
  const [created, joined] = await db.batch([
    db.prepare("SELECT * FROM projects WHERE creator_id = ? AND moderation = 'approved' ORDER BY created_at DESC LIMIT 30").bind(id),
    db.prepare(`SELECT projects.* FROM projects JOIN project_members ON projects.id = project_id
      WHERE member_id = ? AND moderation = 'approved' ORDER BY created_at DESC LIMIT 30`).bind(id),
  ]);
  const photo = secureUrl(profile.photo_url);
  return render(profile.name, `
    ${photo ? `<img class="community-photo" src="${escape(photo)}" width="96" height="96" alt="" referrerpolicy="no-referrer">` : ""}
    ${profile.bio ? `<p class="community-text">${escape(profile.bio)}</p>` : ""}
    ${profile.interests ? `<p><strong>Interests</strong><br>${escape(profile.interests)}</p>` : ""}
    ${profile.expertise ? `<p><strong>Areas of Expertise</strong><br>${escape(profile.expertise)}</p>` : ""}
    <section class="community-section"><h2>Projects Started</h2>${projectCards(created.results, "No published projects yet.")}</section>
    <section class="community-section"><h2>Projects Joined</h2>${projectCards(joined.results, "No projects joined yet.")}</section>`, viewer);
}

async function account(db, member, form) {
  if (form) {
    const name = field(form, "name");
    const bio = field(form, "bio");
    const interests = field(form, "interests");
    const expertise = field(form, "expertise");
    const photo = field(form, "photo_url");
    const photoUrl = secureUrl(photo);
    if (!name || name.length > 100 || bio.length > 600 || interests.length > 240 ||
        expertise.length > 240 || (photo && !photoUrl)) {
      return error("Check Your Profile", "Enter a name and keep the optional fields within their limits. Photos need an HTTPS link.", member, 400);
    }
    await db.prepare("UPDATE members SET name = ?, bio = ?, interests = ?, expertise = ?, photo_url = ? WHERE id = ?")
      .bind(name, bio, interests, expertise, photoUrl, member.id).run();
    return redirect(linkToMember(member.id));
  }
  const [proposals, follows] = await db.batch([
    db.prepare("SELECT id, name, moderation FROM projects WHERE creator_id = ? AND moderation <> 'approved' ORDER BY created_at DESC LIMIT 50").bind(member.id),
    db.prepare(`SELECT projects.* FROM projects JOIN project_follows ON projects.id = project_id
      WHERE member_id = ? AND moderation = 'approved' ORDER BY created_at DESC LIMIT 30`).bind(member.id),
  ]);
  return render("My Profile", `
    <p>Your name and any profile details you add are public. Your email address is private.</p>
    <form class="community-form" method="post">
      ${textField("name", "Name", 100, member.name, { required: true })}
      ${textField("bio", "Short Biography", 600, member.bio, { multiline: true })}
      ${textField("interests", "Interests", 240, member.interests)}
      ${textField("expertise", "Areas of Expertise", 240, member.expertise)}
      ${textField("photo_url", "Photo URL (Optional)", 800, member.photo_url, { type: "url" })}
      ${button("Save Profile")}
    </form>
    ${member.name ? `<p><a href="${linkToMember(member.id)}">View Public Profile</a></p>` : ""}
    <section class="community-section"><h2>My Submissions</h2>${proposals.results.length
      ? `<ul>${proposals.results.map(project => `<li><a href="${linkToProject(project.id)}">${escape(project.name)}</a> · ${project.moderation === "pending" ? "Awaiting Review" : "Declined"}</li>`).join("")}</ul>`
      : "<p>No unpublished submissions.</p>"}</section>
    <section class="community-section"><h2>Followed Projects</h2>${projectCards(follows.results, "No projects followed yet.")}</section>
    ${action("/projects/sign-out", "sign-out", "Sign Out")}`, member);
}

async function signInPage(request, env, form, member) {
  if (member) return redirect(member.name ? "/projects" : "/projects/account");
  if (!env.PLUNK_SIGN_IN_KEY) {
    return error("Sign In", "Project sign-in is temporarily unavailable. You can still browse public projects.", null, 503);
  }
  if (!form) return render("Sign In", `<p>Enter your email for a one-time sign-in link.</p>
    <form class="community-form" method="post">${textField("email", "Email Address", 254, "", { type: "email", required: true })}${button("Email Me a Link")}</form>`, null);
  const email = field(form, "email").toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return error("Check Your Email", "Enter a valid email address.", null, 400);
  }
  const result = await sendSignInLink(request, env, email);
  if (result === "sent") return render("Check Your Email", "<p>Look for your Build for Boston sign-in link. It expires in 15 minutes.</p>", null);
  return error("Try Again Later", "We couldn’t send another sign-in link right now.", null, result === "limited" ? 429 : 502);
}

async function confirmSignIn(env, url, form) {
  if (!form) {
    const token = url.searchParams.get("token");
    if (!validSignInToken(token)) return error("Invalid Sign-In Link", "Request a fresh sign-in link.", null, 400);
    return render("Confirm Sign-In", `<form class="community-form" method="post" action="/projects/sign-in/confirm">
      <input type="hidden" name="token" value="${escape(token)}">${button("Sign In")}</form>`, null);
  }
  const session = await finishSignIn(env, field(form, "token"));
  if (!session) return error("Sign-In Link Expired", "Request a fresh sign-in link.", null, 400);
  return redirect(session.hasProfile ? "/projects" : "/projects/account", session.cookie);
}

export async function community(request, env, url) {
  const db = env.COMMUNITY_DB;
  const path = url.pathname.replace(/\/$/, "");
  if (!db) return error("Projects Unavailable", "Please check back later.", null, 503);
  const post = request.method === "POST";
  if (!post && request.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
  }
  let form;
  if (post) {
    if (request.headers.get("Origin") !== url.origin) return error("Request Blocked", "Submit the form from this website.", null, 403);
    if (!request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")) {
      return error("Invalid Form", "Submit the form from this website.", null, 400);
    }
    if (Number(request.headers.get("Content-Length")) > 32000) return error("Form Too Large", "Shorten the submission and try again.", null, 413);
    const body = await request.text();
    if (body.length > 32000) return error("Form Too Large", "Shorten the submission and try again.", null, 413);
    form = new URLSearchParams(body);
  }
  if (path === "/projects/sign-in/confirm") return confirmSignIn(env, url, form);

  const member = await currentMember(request, env);
  if (path === "/projects/sign-in") return signInPage(request, env, form, member);
  if (!post && path === "/projects") return directory(db, url, member);
  const parts = path.split("/");
  if (!post && parts[1] === "members" && parts.length === 3 && uuid.test(parts[2])) {
    return memberPage(db, parts[2], member);
  }
  if (path === "/projects/account" || path === "/projects/new" || path === "/projects/review" || path === "/projects/sign-out") {
    if (!member) return redirect("/projects/sign-in");
    if (path === "/projects/account") return account(db, member, form);
    if (path === "/projects/new") return post ? propose(db, member, form) : projectForm(member);
    if (path === "/projects/sign-out" && post) return redirect("/projects", await signOut(request, env));
    if (path === "/projects/review" && !post && member.isAdmin) {
      const { results } = await db.prepare("SELECT * FROM projects WHERE moderation = 'pending' ORDER BY created_at, id LIMIT 50").all();
      return render("Review Projects", projectCards(results, "No proposals are waiting for review."), member);
    }
    return error("Action Unavailable", "You don’t have access to this page.", member, 403);
  }
  if (parts[1] === "projects" && uuid.test(parts[2] ?? "")) {
    const project = await loadProject(db, parts[2]);
    if (!canRead(project, member)) return error("Project Not Found", "This project is unavailable.", member, 404);
    if (post && !member) return redirect("/projects/sign-in");
    if (parts.length === 3) {
      return post ? manageProject(db, project, member, form) : projectPage(db, project, member);
    }
    if (post && parts.length === 5 && parts[3] === "posts" && uuid.test(parts[4]) && field(form, "intent") === "hide") {
      await db.prepare("UPDATE project_posts SET hidden = 1 WHERE id = ? AND project_id = ? AND (member_id = ? OR ? = 1)")
        .bind(parts[4], project.id, member.id, member.isAdmin ? 1 : 0).run();
      return redirect(linkToProject(project.id));
    }
  }
  return error("Page Not Found", "This page is unavailable.", member, 404);
}

async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || 'Something went wrong. Please try again.');
    err.status = response.status;
    throw err;
  }
  return data;
}

const STATUSES = ['New', 'Contacted', 'Follow-up Scheduled', 'Enrolled', 'Not Interested'];

// Public website: hydrate dynamic courses & handle enquiry form
const form = document.querySelector('#enquiry');
if (form) {
  const courseCards = document.querySelector('#course-cards');
  const programSelect = form.elements.program;

  function bindBatchLinks() {
    document.querySelectorAll('[data-batch]').forEach(link => {
      link.addEventListener('click', () => {
        programSelect.value = link.dataset.batch;
      });
    });
  }

  bindBatchLinks();

  // Hydrate courses from /api/courses so staff edits appear live
  api('/api/courses')
    .then(courses => {
      if (!Array.isArray(courses) || courses.length === 0) return;

      if (courseCards) {
        courseCards.replaceChildren();
        for (const c of courses) {
          const article = document.createElement('article');

          const tag = document.createElement('p');
          tag.className = 'tag';
          tag.textContent = c.tag;

          const h3 = document.createElement('h3');
          h3.textContent = c.name;

          const desc = document.createElement('p');
          desc.textContent = c.description;

          const details = document.createElement('p');
          details.className = 'details';
          details.append(document.createTextNode(c.schedule));
          details.append(document.createElement('br'));
          const strong = document.createElement('strong');
          strong.textContent = c.fee;
          details.append(strong);

          const link = document.createElement('a');
          link.href = '#enquire';
          link.dataset.batch = c.name;
          link.textContent = 'Try this batch';

          article.append(tag, h3, desc, details, link);
          courseCards.append(article);
        }
        bindBatchLinks();
      }

      const currentSelection = programSelect.value;
      programSelect.replaceChildren();
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = 'Select a batch';
      programSelect.append(placeholder);

      for (const c of courses) {
        const option = document.createElement('option');
        option.value = c.name;
        option.textContent = c.name;
        programSelect.append(option);
      }
      if (currentSelection) programSelect.value = currentSelection;
    })
    .catch(() => {
      // Keep static fallback HTML if offline or unavailable
    });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const status = document.querySelector('#form-status');
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    status.hidden = false;
    status.textContent = 'Sending your request…';
    try {
      const payload = Object.fromEntries(new FormData(form));
      await api('/api/enquiries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      form.reset();
      status.textContent = 'Thank you! Your trial class request is received. Our coordinator will call you shortly.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

// Staff dashboard
const dashboardPanel = document.querySelector('#dashboard-panel');
const loginPanel = document.querySelector('#login-panel');
if (dashboardPanel && loginPanel) {
  const loginForm = document.querySelector('#login-form');
  const loginStatus = document.querySelector('#login-status');
  const logoutBtn = document.querySelector('#logout-btn');
  const table = document.querySelector('#enquiries');
  const filter = document.querySelector('#filter');
  const searchInput = document.querySelector('#search');
  const refresh = document.querySelector('#refresh');
  const statusEl = document.querySelector('#dashboard-status');
  const coursesEditor = document.querySelector('#courses-editor');

  const dateFormat = new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata'
  });

  let enquiries = [];
  let searchTimer = null;

  function cleanPhoneForWa(phone) {
    const digits = String(phone).replace(/\D/g, '');
    return digits.length === 10 ? '91' + digits : digits;
  }

  function renderEnquiries() {
    table.tBodies[0].replaceChildren();
    for (const enquiry of enquiries) {
      const row = table.tBodies[0].insertRow();
      row.insertCell().textContent = enquiry.name;

      // Phone cell with call + WhatsApp quick links
      const phoneCell = row.insertCell();
      const telLink = document.createElement('a');
      telLink.href = 'tel:' + enquiry.phone;
      telLink.textContent = enquiry.phone;
      const waLink = document.createElement('a');
      waLink.href = 'https://wa.me/' + cleanPhoneForWa(enquiry.phone);
      waLink.target = '_blank';
      waLink.rel = 'noopener noreferrer';
      waLink.className = 'wa-link';
      waLink.textContent = 'WA';
      waLink.title = 'Message on WhatsApp';
      phoneCell.append(telLink, ' ', waLink);

      row.insertCell().textContent = enquiry.program;
      row.insertCell().textContent = dateFormat.format(new Date(enquiry.created_at));

      // Status select
      const statusCell = row.insertCell();
      const select = document.createElement('select');
      select.className = 'status-select';
      select.ariaLabel = 'Status for ' + enquiry.name;
      for (const s of STATUSES) {
        const opt = document.createElement('option');
        opt.value = s;
        opt.textContent = s;
        select.append(opt);
      }
      select.value = enquiry.status;
      select.addEventListener('change', async () => {
        const prev = enquiry.status;
        select.disabled = true;
        try {
          await api('/api/enquiries/' + encodeURIComponent(enquiry.id), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: select.value })
          });
          enquiry.status = select.value;
          statusEl.textContent = `Updated ${enquiry.name} to "${enquiry.status}".`;
        } catch (error) {
          select.value = prev;
          statusEl.textContent = error.message;
        } finally {
          select.disabled = false;
        }
      });
      statusCell.append(select);

      // Notes input + save
      const notesCell = row.insertCell();
      const notesWrap = document.createElement('div');
      notesWrap.className = 'notes-cell';
      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.maxLength = 500;
      noteInput.value = enquiry.notes || '';
      noteInput.placeholder = 'Add follow-up note…';
      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'button small row-action';
      saveBtn.textContent = 'Save';
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          await api('/api/enquiries/' + encodeURIComponent(enquiry.id), {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notes: noteInput.value })
          });
          enquiry.notes = noteInput.value.trim();
          statusEl.textContent = `Saved notes for ${enquiry.name}.`;
        } catch (error) {
          statusEl.textContent = error.message;
        } finally {
          saveBtn.disabled = false;
        }
      });
      notesWrap.append(noteInput, saveBtn);
      notesCell.append(notesWrap);
    }

    table.hidden = enquiries.length === 0;
    statusEl.textContent = enquiries.length
      ? `${enquiries.length} ${enquiries.length === 1 ? 'enquiry' : 'enquiries'}`
      : 'No enquiries match the current filter.';
  }

  async function loadEnquiries() {
    refresh.disabled = true;
    try {
      const params = new URLSearchParams();
      if (filter.value && filter.value !== 'All') params.set('status', filter.value);
      if (searchInput.value.trim()) params.set('q', searchInput.value.trim());
      enquiries = await api('/api/enquiries?' + params.toString());
      renderEnquiries();
    } catch (error) {
      if (error.status === 401) {
        showLogin();
        return;
      }
      statusEl.textContent = error.message;
    } finally {
      refresh.disabled = false;
    }
  }

  async function loadCoursesAdmin() {
    try {
      const courses = await api('/api/courses');
      coursesEditor.replaceChildren();
      for (const course of courses) {
        const card = document.createElement('form');
        card.className = 'course-edit-card';
        card.innerHTML = `
          <label>Tag<input name="tag" required></label>
          <label>Batch Name<input name="name" required></label>
          <label>Description<input name="description" required></label>
          <label>Schedule<input name="schedule" required></label>
          <label>Fee<input name="fee" required></label>
          <div class="course-edit-actions">
            <button class="button small" type="submit">Save batch</button>
            <span class="course-save-msg" role="status"></span>
          </div>
        `;
        card.elements.tag.value = course.tag;
        card.elements.name.value = course.name;
        card.elements.description.value = course.description;
        card.elements.schedule.value = course.schedule;
        card.elements.fee.value = course.fee;

        const msg = card.querySelector('.course-save-msg');
        const btn = card.querySelector('button[type="submit"]');
        card.addEventListener('submit', async e => {
          e.preventDefault();
          btn.disabled = true;
          msg.textContent = 'Saving…';
          try {
            await api('/api/courses/' + encodeURIComponent(course.id), {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(Object.fromEntries(new FormData(card)))
            });
            msg.textContent = 'Saved!';
          } catch (error) {
            msg.textContent = error.message;
          } finally {
            btn.disabled = false;
          }
        });
        coursesEditor.append(card);
      }
    } catch {
      // Ignore if unavailable
    }
  }

  function showDashboard() {
    loginPanel.hidden = true;
    dashboardPanel.hidden = false;
    logoutBtn.hidden = false;
    loadEnquiries();
    loadCoursesAdmin();
  }

  function showLogin() {
    dashboardPanel.hidden = true;
    logoutBtn.hidden = true;
    loginPanel.hidden = false;
  }

  loginForm.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = loginForm.querySelector('button[type="submit"]');
    btn.disabled = true;
    loginStatus.hidden = false;
    loginStatus.textContent = 'Signing in…';
    try {
      await api('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: loginForm.elements.passcode.value })
      });
      loginForm.reset();
      loginStatus.hidden = true;
      showDashboard();
    } catch (error) {
      loginStatus.textContent = error.message;
    } finally {
      btn.disabled = false;
    }
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });

  refresh.addEventListener('click', loadEnquiries);
  filter.addEventListener('change', loadEnquiries);
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadEnquiries, 250);
  });

  api('/api/auth/me')
    .then(res => (res.authenticated ? showDashboard() : showLogin()))
    .catch(() => showLogin());
}

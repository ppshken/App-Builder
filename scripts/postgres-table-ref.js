for (const form of document.querySelectorAll('.entry-form')) {
  let sequence=0,timer,task;
  const status=form.querySelector('[data-required-status]');
  async function evaluate(version){
    const controller=new AbortController();task=controller;
    const query=new URL(form.action);query.searchParams.set('evaluate','required');
    try{
      const response=await fetch(query,{method:'POST',body:new URLSearchParams(new FormData(form)),signal:controller.signal,cache:'no-store'});
      if(!response.ok)throw new Error();
      const state=await response.json();if(version!==sequence)return;
      for(const field of state.fields){
        const control=Array.from(form.elements).find(item=>item.type!=='hidden'&&(item.name===field.name||item.name===field.name+'[]'));
        if(!control)continue;
        if(Array.isArray(field.choices)&&control.tagName==='SELECT'){
          const selected=Array.from(control.selectedOptions,option=>option.value);
          const choices=[...new Set([...field.choices,...selected.filter(Boolean)])];
          control.replaceChildren();
          if(!control.multiple)control.add(new Option('เลือกค่า','',false,selected.includes('')));
          for(const choice of choices)control.add(new Option(choice,choice,false,selected.includes(choice)));
        }
        control.required=field.required;
        const wrapper=control.closest('[data-form-field]');
        if(wrapper)wrapper.hidden=field.visible===false;
        if(field.visible===false)control.required=false;
        for(const mirror of Array.from(form.querySelectorAll('[data-locked-value]')))if(mirror.dataset.lockedValue===field.name)mirror.remove();
        const locked=field.editable===false;
        control.setAttribute('aria-readonly',String(locked));
        if(control.tagName==='SELECT'){
          control.disabled=locked;
          if(locked)for(const option of control.selectedOptions){
            const mirror=document.createElement('input');mirror.type='hidden';mirror.name=control.name;mirror.value=option.value;mirror.dataset.lockedValue=field.name;form.append(mirror);
          }
        }else control.readOnly=locked;
        const marker=Array.from(form.querySelectorAll('[data-required-for]')).find(item=>item.dataset.requiredFor===field.name);
        if(marker)marker.textContent=field.required?' *':'';
      }
      status.textContent='';
    }catch{if(version===sequence)status.textContent='ประเมินช่องบังคับไม่ได้ ระบบจะตรวจอีกครั้งเมื่อบันทึก';}
  }
  function changed(event){
    if(event&&(!event.target.name||event.target.name==='__version'))return;
    sequence++;clearTimeout(timer);task?.abort();
    const version=sequence;timer=setTimeout(()=>evaluate(version),200);
  }
  form.addEventListener('input',changed);form.addEventListener('change',changed);changed();
}

for (const field of document.querySelectorAll('[data-ref-field]')) {
  const controls = field.querySelector('.ref-controls');
  const search = field.querySelector('input[type=search]');
  const select = field.querySelector('select');
  const more = field.querySelector('button');
  const status = field.querySelector('[role=status]');
  const form = field.closest('form');
  const formQuery = new URL(form.action).searchParams;
  const deps = new Set((field.dataset.refDeps || '').split(',').filter(Boolean));
  let cursor = field.dataset.cursor || null;
  let task, timer, retry = false;

  function updateControls(loading) {
    more.hidden = !cursor && !retry;
    more.disabled = loading;
    more.textContent = retry ? 'ลองใหม่' : 'โหลดเพิ่มเติม';
  }

  function clearResults() {
    for (const option of [...select.options]) {
      if (option.value && !option.selected) option.remove();
    }
  }

  async function fetchOptions(next) {
    const request = new AbortController();
    task = request;
    retry = false;
    const params = new URLSearchParams(formQuery);
    params.set('ref', field.dataset.refField);
    params.set('q', search.value.trim());
    if (next) params.set('cursor', next);
    status.textContent = 'กำลังค้นหา…';
    updateControls(true);
    try {
      const response = await fetch('/ref?' + params, {method: 'POST', body: new URLSearchParams(new FormData(form)), signal: request.signal, cache: 'no-store'});
      if (!response.ok) throw new Error();
      const page = await response.json();
      if (task !== request) return;
      const existing = new Set(Array.from(select.options, option => option.value));
      for (const option of page.options) {
        if (!existing.has(String(option.id))) select.add(new Option(option.label, String(option.id)));
      }
      cursor = page.cursor;
      status.textContent = page.options.length ? '' : cursor ? 'ยังไม่พบรายการในช่วงนี้ กดโหลดเพิ่มเติมเพื่อค้นหาต่อ' : 'ไม่พบรายการที่ตรงกับคำค้น';
    } catch {
      if (task !== request) return;
      retry = true;
      status.textContent = 'ค้นหา Ref ไม่สำเร็จ กรุณาลองใหม่';
    } finally {
      if (task === request) updateControls(false);
    }
  }

  function resetSearch() {
    clearTimeout(timer);
    task?.abort();
    task = null;
    cursor = null;
    retry = false;
    clearResults();
    status.textContent = 'กำลังค้นหา…';
    updateControls(true);
  }

  search.addEventListener('input', () => {
    resetSearch();
    timer = setTimeout(() => fetchOptions(null), 200);
  });
  search.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    resetSearch();
    fetchOptions(null);
  });
  more.addEventListener('click', () => {
    if (retry) {
      resetSearch();
      fetchOptions(null);
    } else if (cursor) {
      fetchOptions(cursor);
    }
  });
  if (deps.size) {
    const onDepChange = event => {
      const name = event.target?.name?.replace(/\[\]$/, '');
      if (!name || !deps.has(name)) return;
      resetSearch();
      timer = setTimeout(() => fetchOptions(null), 200);
    };
    form.addEventListener('input', onDepChange);
    form.addEventListener('change', onDepChange);
  }
  controls.hidden = false;
  updateControls(false);
}

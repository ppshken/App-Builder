"use client";
import './pdf-preview-frame.css';
import {useEffect,useMemo,useRef,useState} from 'react';

const MM_TO_PX=96/25.4;

// Screen-only scaling & interactive zoom/pan. The original report HTML and print dimensions stay unchanged.
export default function PdfPreviewFrame({html,title,className,orientation,designed}:{html:string;title:string;className?:string;orientation:string;designed:boolean}){
  const frame=useRef<HTMLDivElement>(null);
  const [size,setSize]=useState({width:0,height:0});
  const [zoomMode,setZoomMode]=useState<'fit'|'custom'>('fit');
  const [customScale,setCustomScale]=useState(1);
  const [pan,setPan]=useState({x:0,y:0});
  const [dragging,setDragging]=useState(false);
  const dragRef=useRef<{startX:number;startY:number;origX:number;origY:number}|null>(null);

  useEffect(()=>{
    const el=frame.current;
    if(!el)return;
    const measure=()=>{
      const width=el.clientWidth,height=el.clientHeight;
      if(width>0&&height>0)setSize(old=>old.width===width&&old.height===height?old:{width,height});
    };
    measure();
    const observer=new ResizeObserver(measure);
    observer.observe(el);
    return()=>observer.disconnect();
  },[]);

  const metrics=useMemo(()=>{
    const dimensions=/class="designed-page" style="position:relative;width:([0-9.]+)mm;height:([0-9.]+)mm/.exec(html);
    const marginMatch=/@page\s*\{[^}]*\bmargin:\s*([0-9.]+)mm\b/i.exec(html);
    const margin=marginMatch?Number(marginMatch[1]):16;
    const contentWidth=dimensions?Number(dimensions[1]):orientation==='landscape'?265:178;
    const contentHeight=dimensions?Number(dimensions[2]):orientation==='landscape'?178:265;
    const width=contentWidth+2*margin;
    const height=contentHeight+2*margin;
    const pageCount=designed?Math.max(1,(html.match(/class="designed-page"/g)||[]).length):1;
    const pageGap=20;
    const pad=16;
    const stageWidthPx=Math.ceil(width*MM_TO_PX+pad*2);
    const stageHeightPx=Math.ceil(pageCount*height*MM_TO_PX+Math.max(0,pageCount-1)*pageGap+pad*2);
    return {margin,width,height,pageCount,pageGap,pad,stageWidthPx,stageHeightPx};
  },[html,orientation,designed]);

  const fitScale=useMemo(()=>{
    if(!size.width||!size.height)return 1;
    return Math.max(0.1,Math.min(2,(size.width-32)/metrics.stageWidthPx,(size.height-24)/(metrics.height*MM_TO_PX+metrics.pad*2)));
  },[size,metrics]);

  const scale=zoomMode==='fit'?fitScale:customScale;
  const percent=Math.round(scale*100);

  // Center paper horizontally whenever returning to fit or when html/size initializes
  const centerPan=(nextScale:number)=>{
    const scaledW=metrics.stageWidthPx*nextScale;
    const x=size.width>scaledW?Math.round((size.width-scaledW)/2):12;
    return {x,y:12};
  };

  useEffect(()=>{
    if(size.width>0&&zoomMode==='fit'){
      setPan(centerPan(fitScale));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[size.width,size.height,fitScale,zoomMode,html]);

  const applyZoom=(nextScale:number)=>{
    const clamped=Math.max(0.25,Math.min(3,Math.round(nextScale*100)/100));
    const cx=size.width/2,cy=size.height/2;
    const ratio=clamped/scale;
    setZoomMode('custom');
    setCustomScale(clamped);
    setPan(old=>({
      x:Math.round(cx-(cx-old.x)*ratio),
      y:Math.round(cy-(cy-old.y)*ratio),
    }));
  };

  const resetFit=()=>{
    setZoomMode('fit');
    setPan(centerPan(fitScale));
  };

  const resetActual=()=>{
    setZoomMode('custom');
    setCustomScale(1);
    setPan(centerPan(1));
  };

  useEffect(()=>{
    const el=frame.current;
    if(!el||!designed)return;
    const onWheel=(ev:WheelEvent)=>{
      ev.preventDefault();
      if(ev.ctrlKey||ev.metaKey){
        const step=ev.deltaY>0?-0.15:0.15;
        applyZoom(scale+step);
      }else if(ev.shiftKey){
        setPan(old=>({x:old.x-ev.deltaY,y:old.y}));
      }else{
        setPan(old=>({x:old.x-ev.deltaX,y:old.y-ev.deltaY}));
      }
    };
    el.addEventListener('wheel',onWheel,{passive:false});
    return()=>el.removeEventListener('wheel',onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[designed,scale,size.width,size.height]);

  const source=useMemo(()=>{
    if(!designed)return html;
    const screenStyle='<style data-pdf-preview-display>@media screen{html,body{margin:0!important;padding:0!important;background:transparent!important;overflow:hidden!important}body{width:'+metrics.stageWidthPx+'px;padding:'+metrics.pad+'px!important;box-sizing:border-box}.pdf-preview-paper{box-sizing:border-box;width:'+metrics.width+'mm;height:'+metrics.height+'mm;padding:'+metrics.margin+'mm;background:#fff;box-shadow:0 2px 10px #0003;margin:0 auto '+metrics.pageGap+'px}.pdf-preview-paper:last-of-type{margin-bottom:0}.designed-page{background:#fff;margin:0;box-shadow:none}}</style>';
    const paperHtml=html.replace(/(<section class="designed-page"[^>]*>)([\s\S]*?<\/section>)/g,'<div class="pdf-preview-paper">$1$2</div>');
    return paperHtml.replace(/<\/head>/i,screenStyle+'</head>');
  },[html,designed,metrics]);

  let issues:string[]=[];
  let count=0;
  try{
    const messages=/<meta name="pdf-overflow-messages" content="([^"]*)">/.exec(html);
    const total=/<meta name="pdf-overflow-count" content="([0-9]+)">/.exec(html);
    const parsed=messages?JSON.parse(decodeURIComponent(messages[1])):[];
    if(Array.isArray(parsed))issues=parsed.filter((v):v is string=>typeof v==='string').slice(0,20);
    count=total?Number(total[1]):issues.length;
  }catch{}

  const onPointerDown=(ev:React.PointerEvent<HTMLDivElement>)=>{
    if(!designed||ev.button!==0)return;
    ev.preventDefault();
    ev.currentTarget.setPointerCapture(ev.pointerId);
    dragRef.current={startX:ev.clientX,startY:ev.clientY,origX:pan.x,origY:pan.y};
    setDragging(true);
  };
  const onPointerMove=(ev:React.PointerEvent<HTMLDivElement>)=>{
    if(!dragRef.current)return;
    const dx=ev.clientX-dragRef.current.startX;
    const dy=ev.clientY-dragRef.current.startY;
    setPan({x:dragRef.current.origX+dx,y:dragRef.current.origY+dy});
  };
  const onPointerUp=(ev:React.PointerEvent<HTMLDivElement>)=>{
    if(!dragRef.current)return;
    dragRef.current=null;
    setDragging(false);
    try{ev.currentTarget.releasePointerCapture(ev.pointerId);}catch{}
  };

  return (
    <div className={'pdf-preview-container '+(className||'')}>
      {issues.length>0&&(
        <div className="pdf-overflow-notice" role="alert">
          <strong>พบเนื้อหาล้นช่องตาราง {count} ช่อง · ยังสร้าง PDF ไม่ได้</strong>
          <p>ช่องที่มีปัญหาแสดงกรอบสีแดง กรุณาปรับความสูงแถว ขนาดรูป หรือขนาดตัวอักษร แล้วพรีวิวใหม่</p>
          <details open>
            <summary>ตำแหน่งที่ต้องแก้ไข</summary>
            <ul>{issues.map((message,i)=><li key={i}>{message}</li>)}</ul>
            {count>issues.length&&<small>แสดง {issues.length} จาก {count} ช่อง</small>}
          </details>
        </div>
      )}
      {designed&&(
        <div className="pdf-preview-toolbar" role="toolbar" aria-label="ควบคุมการซูมตัวอย่าง PDF">
          <div className="pdf-preview-zoom-group">
            <button type="button" aria-label="ซูมออก" disabled={percent<=25} onClick={()=>applyZoom(scale-0.2)}>−</button>
            <output aria-label="ระดับซูมตัวอย่าง">{percent}%</output>
            <button type="button" aria-label="ซูมเข้า" disabled={percent>=300} onClick={()=>applyZoom(scale+0.2)}>+</button>
            <button type="button" aria-pressed={zoomMode==='fit'} onClick={resetFit}>พอดีหน้า</button>
            <button type="button" aria-pressed={zoomMode==='custom'&&percent===100} onClick={resetActual}>100%</button>
          </div>
          <small className="pdf-preview-hint">ลากเพื่อเลื่อนดู · Ctrl + ล้อเมาส์ซูม · ดับเบิลคลิกเพื่อรีเซ็ต</small>
        </div>
      )}
      <div
        ref={frame}
        className={'pdf-preview-frame'+(designed?' is-interactive':'')+(dragging?' is-dragging':'')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={()=>{if(designed)resetFit();}}
      >
        {designed?(
          size.width>0&&(
            <div
              className="pdf-preview-stage"
              style={{
                width:metrics.stageWidthPx+'px',
                height:metrics.stageHeightPx+'px',
                transform:`translate3d(${pan.x}px,${pan.y}px,0) scale(${scale})`,
              }}
            >
              <iframe
                key={source}
                title={title}
                sandbox=""
                srcDoc={source}
                style={{width:metrics.stageWidthPx+'px',height:metrics.stageHeightPx+'px',pointerEvents:'none'}}
              />
            </div>
          )
        ):(
          <iframe key={source} title={title} sandbox="" srcDoc={source}/>
        )}
      </div>
    </div>
  );
}

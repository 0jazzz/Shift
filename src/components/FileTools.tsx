import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import { Archive, Check, ChevronDown, Crop, File, FilePenLine, FileStack, Maximize, RotateCw, X } from 'lucide-react'
import { tools, type Tool } from '../tools'
import { useImageThumbnail } from './ImagePreview'
import ImageEditorModal from './ImageEditorModal'
import './file-tools.css'

const extensions: Record<string,string> = {yaml:'yaml',tocsv:'csv',totsv:'tsv',tojsonl:'jsonl'}
const name = (path:string) => path.split(/[\\/]/).pop() || path
const byId = new Map(tools.map(t=>[t.id,t]))
const data: Record<string,string[]> = {
    csv:['csv'], tsv:['tsv'], yaml:['unyaml'], yml:['unyaml'], jsonl:['jsonl'], ndjson:['jsonl'],
    json:['pretty','compact','tocsv','totsv','yaml','tojsonl']
}
const labels: Record<string,string> = {
    imgfit:'Resize', imgcompress:'Compress', imgcrop:'Crop', imgrotate:'Rotate',
    pdfcompress:'Optimize', pdftext:'Extract text', pdfrotate:'Rotate', filezip:'View contents',
    zip:'Create ZIP', filehash:'Checksum', filehex:'View hex'
}
const icons: Record<string,typeof Crop> = {imgfit:Maximize,imgrotate:RotateCw,imgcrop:Crop,pdfrotate:RotateCw,zip:Archive}
const imagePath = (path:string)=>/\.(png|jpe?g|webp|gif|bmp|ico)$/i.test(path)
function actions(path:string) {
    const ext = name(path).split('.').pop()?.toLowerCase() || ''
    const groups: Record<string,string[]> = {}
    if(imagePath(path)) {
        groups.Image=['imgfit','imgcompress','imgcrop','imgrotate','imgresize','imgflip','imgvertical']
        groups.Effects=['imggray','imgblur','imginvert']
        groups.Export=['imgwebp','imgstrip','imgicon','imgavatar','imgog','imgpost','imgthumb']
    } else if(ext==='pdf') {
        groups.Pages=['pdfsplit','pdfcompress','pdfrotate','pdftext','pdfmerge']
    } else if(Object.hasOwnProperty.call(data,ext)) {
        groups.Data=data[ext]
    } else if(ext==='zip') groups.Archive=['filezip']
    groups.File=['zip','filehash','filehex','file64']
    if(imagePath(path)) groups.File.unshift('imginfo')
    if(ext==='pdf') groups.File.unshift('pdfinfo')
    return groups
}

type Selection = {tool:Tool, files:string[]}
function launch(id:string, files:string[]) {
    window.dispatchEvent(new CustomEvent('shift-tools',{detail:{tool:byId.get(id)!,files}}))
}

export function FileActions({path}:{path:string}) {
    const groups=actions(path)
    const isPdf = /\.pdf$/i.test(path)
    const quick=Object.values(groups).flat().slice(0, isPdf ? 3 : 4)
    const [expanded,setExpanded]=useState(false)
    const openPdfStudio = () => window.dispatchEvent(new CustomEvent('shift-pdf-studio', { detail: path }))
    return <div className="file-actions" aria-label={`Actions for ${name(path)}`}>
        {isPdf && (
            <button
                onClick={openPdfStudio}
                className="!bg-blue-500/15 hover:!bg-blue-500/25 !text-blue-300 font-medium"
            >
                <FilePenLine size={13} className="!text-blue-300" />
                Open Editor
            </button>
        )}
        {quick.map(id=>{
            const Icon=icons[id]
            return <button key={id} onClick={()=>launch(id,[path])}>
                {Icon && <Icon size={13}/>}{labels[id] || byId.get(id)!.title}
            </button>
        })}
        <button onClick={()=>setExpanded(true)} aria-label={`More actions for ${name(path)}`}>More <ChevronDown size={13}/></button>
        {expanded && <dialog ref={node=>{if(node && !node.open) node.showModal()}} onClose={()=>setExpanded(false)} aria-label={`Actions for ${name(path)}`} className="file-tools custom-scrollbar">
            <header><h2 className="truncate">{name(path)}</h2><button aria-label="Close" onClick={()=>setExpanded(false)}><X size={17}/></button></header>
            {Object.entries(groups).map(([group,ids])=><section key={group}>
                <h3>{group}</h3>
                {ids.map(id=><button key={id} onClick={()=>{setExpanded(false);launch(id,[path])}}>{byId.get(id)!.title}</button>)}
            </section>)}
        </dialog>}
    </div>
}

export function BatchActions({paths}:{paths:string[]}) {
    const pdfs=paths.filter(p=>/\.pdf$/i.test(p))
    return <div className="batch-actions">
        {pdfs.length>1 && <button onClick={()=>launch('pdfmerge',pdfs)}><FileStack size={14}/>Merge {pdfs.length} PDFs</button>}
        {paths.length>1 && <button onClick={()=>launch('zip',paths)}><Archive size={14}/>Zip all</button>}
    </div>
}

export default function FileTools() {
    const [active,setActive]=useState<Selection>()
    useEffect(()=>{
        const show=(event:Event)=>setActive((event as CustomEvent<Selection>).detail)
        window.addEventListener('shift-tools',show)
        return ()=>window.removeEventListener('shift-tools',show)
    },[])
    if (!active) return null
    if ((active.tool.id === 'imgcrop' || active.tool.id === 'imgrotate') && active.files[0]) {
        return (
            <ImageEditorModal
                path={active.files[0]}
                initialMode={active.tool.id === 'imgcrop' ? 'crop' : 'rotate'}
                onClose={() => setActive(undefined)}
            />
        )
    }
    return <Workspace initial={active} close={()=>setActive(undefined)}/>
}

function Workspace({initial,close}:{initial:Selection,close:()=>void}){
    const dialog=useRef<HTMLDialogElement>(null)
    const [files,setFiles]=useState(initial.files)
    const tool=initial.tool
    const [option,setOption]=useState(tool.value || '')
    const [busy,setBusy]=useState(false)
    const [result,setResult]=useState('')
    const [error,setError]=useState('')
    const [saved,setSaved]=useState('')
    const multiple=tool.id==='zip'||tool.id==='pdfmerge'
    const path=files[0] || ''
    const thumb=useImageThumbnail(path,undefined,!!path && imagePath(path))
    const ext=tool.ext || extensions[tool.id] || (tool.group==='Data'?'json':'txt')
    const clear=()=>{setResult('');setError('');setSaved('')}
    useEffect(()=>{
        const node=dialog.current!
        node.showModal()
        return ()=>node.close()
    },[])
    useEffect(()=>{
        const append=(event:Event)=>{
            if(!multiple || busy)return
            const paths=(event as CustomEvent<string[]>).detail
            if(tool.id==='pdfmerge' && paths.some(p=>!p.toLowerCase().endsWith('.pdf'))){setError('Choose PDF files to merge.');return}
            clear()
            setFiles(old=>Array.from(new Set([...old,...paths])))
        }
        window.addEventListener('shift-tools-drop',append)
        return ()=>window.removeEventListener('shift-tools-drop',append)
    },[multiple,busy,tool])

    async function pick(){
        try {
            const picked=await open({multiple:true,filters:tool.id==='pdfmerge'?[{name:'PDF',extensions:['pdf']}]:undefined})
            if(picked) window.dispatchEvent(new CustomEvent('shift-tools-drop',{detail:picked}))
        }catch(e){setError(String(e))}
    }
    async function run(write:boolean){
        setBusy(true);clear()
        try{
            const destination=write?await save({defaultPath:(files.length>1?(tool.id==='zip'?'Archive':'Merged'):name(path).replace(/\.[^.]+$/,'')+'-edited')+'.'+ext,filters:[{name:ext.toUpperCase(),extensions:[ext]}]}):null
            if(write&&!destination)return
            const output=await invoke<string>('run_tool',{tool:tool.id,files,option,destination})
            setResult(output || 'No content found.')
            if(destination)setSaved(destination)
        }catch(e){setError(String(e))}finally{setBusy(false)}
    }
    return <dialog ref={dialog} aria-label={tool.title} className="file-tools custom-scrollbar" onCancel={e=>{e.preventDefault();if(!busy)close()}}>
        <main>
            <header><h2>{tool.title}</h2><button aria-label="Close" disabled={busy} onClick={close}><X size={18}/></button></header>
            {multiple ? <button className="tool-picker" disabled={busy} onClick={pick}>Add {tool.id==='pdfmerge'?'PDFs':'files'}…</button> :
                <div className="tool-picker">{thumb?<img src={thumb} alt=""/>:<File size={20}/>}<span>{name(path)}</span></div>}
            <p>{tool.group==='Images'?'PNG, JPEG, GIF, WebP, BMP or ICO · first frame only':tool.group==='Data'?'UTF-8 files up to 4 MiB':tool.id==='pdfmerge'?'Unlocked PDFs · merges pages only, excluding bookmarks and forms':tool.group==='PDF'?'Unlocked PDF · pages stay in source order':tool.id==='zip'?'Up to 256 MiB total':tool.id==='file64'?'Up to 3 MB':'Processed on this device'}</p>
            {multiple && files.map((file,i)=><div key={file} className="flex items-center gap-3 py-1">
                <span className="truncate flex-1" title={file}>{i+1}. {name(file)}</span>
                {files.length>1 && <button disabled={busy} onClick={()=>{setFiles(files.filter((_,j)=>j!==i));clear()}}>Remove</button>}
                {i>0 && <button disabled={busy} onClick={()=>{const next=files.slice();next.splice(i-1,0,...next.splice(i,1));setFiles(next);clear()}}>Move up</button>}
            </div>)}
            {tool.label && <label>{tool.label}<input disabled={busy} value={option} onChange={e=>{clear();setOption(e.target.value)}}/></label>}
            <div className="tool-actions">
                {!tool.ext && <button disabled={!path||busy} onClick={()=>run(false)}>Preview</button>}
                <button disabled={!path||busy||(tool.id==="pdfmerge" && files.length<2)} onClick={()=>run(true)}>{busy?'Working…':'Save '+ext.toUpperCase()+' as…'}</button>
            </div>
            {error && <p role="alert">{error}</p>}
            {result && <pre className="custom-scrollbar">{result}</pre>}
            {saved && <button className="tool-reveal" onClick={()=>window.electron.send('toMain',{type:'openFile',path:saved})}><Check size={14}/> Show in folder</button>}
        </main>
    </dialog>
}

import { expect,it } from 'vitest';
import { attachmentKind, readAttachment, MAX_TEXT_BYTES } from '../src/ai/attachments';
import { jpegMessage } from '../src/ai/client';
it('filters and truncates attachments and serializes PDF files',async()=>{
 expect(attachmentKind(new File(['x'],'malware.exe'))).toBeUndefined();
 expect(attachmentKind(new File(['x'],'photo.png',{type:'image/png'}))).toBe('image');
 const file=await readAttachment(new File(['x'.repeat(MAX_TEXT_BYTES+10)],'plan.csv'));
 expect(file).toMatchObject({kind:'text',truncated:true,text:'x'.repeat(MAX_TEXT_BYTES)});
 const pdf=await readAttachment(new File(['%PDF-1.7'],'plan.pdf'));
 const request=await jpegMessage('Read',[],undefined,[pdf]);
 expect(request.content).toEqual([{type:'text',text:'Read'},{type:'file',file:{filename:'plan.pdf',file_data:'data:application/pdf;base64,JVBERi0xLjc='}}]);
});

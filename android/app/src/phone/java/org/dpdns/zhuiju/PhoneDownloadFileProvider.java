package org.dpdns.zhuiju;

import android.content.ContentValues;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import androidx.core.content.FileProvider;
import java.io.File;

/** Download-only, non-writable sharing surface. HLS package directories are never shared as a file. */
public final class PhoneDownloadFileProvider extends FileProvider {
    private boolean isOwnedCompletedUri(Uri uri){PhoneDownloadQueue queue=new PhoneDownloadQueue(getContext(),false);try{org.json.JSONArray tasks=queue.snapshot();for(int i=0;i<tasks.length();i++){org.json.JSONObject t=tasks.optJSONObject(i);if(t==null||!"done".equals(t.optString("status")))continue;File file=new File(t.optString("path"));if(!PhoneDownloadLibrary.isShareableCompletedFile(new File(getContext().getFilesDir(),"Downloads"),"done",file.getAbsolutePath()))continue;Uri expected=getUriForFile(getContext(),getContext().getPackageName()+".downloads",file);if(expected.equals(uri))return true;}return false;}finally{queue.close();}}
    @Override public ParcelFileDescriptor openFile(Uri uri,String mode)throws java.io.FileNotFoundException{if(!"r".equals(mode)||!isOwnedCompletedUri(uri))throw new java.io.FileNotFoundException("read-only completed download only");return super.openFile(uri,"r");}
    @Override public int delete(Uri uri,String selection,String[] selectionArgs){return 0;}
    @Override public int update(Uri uri,ContentValues values,String selection,String[] selectionArgs){return 0;}
    @Override public Uri insert(Uri uri,ContentValues values){throw new UnsupportedOperationException("read-only");}
}

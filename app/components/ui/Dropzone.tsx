'use client';

import React, { useCallback } from 'react';
import { Accept, FileRejection, useDropzone } from 'react-dropzone';
import { cn } from '@/lib/utils';
import { resolveDroppedFiles } from './dropzone-utils';

interface Props {
    title?: string
    className?: string
    accept?: Accept
    disabled?: boolean
    maxFiles?: number
    onFileDrop: (acceptedFiles: File[]) => void
    onDropRejected?: (fileRejections: FileRejection[]) => void
    onFileDialogOpen?: () => void
}

function Dropzone({ title = "Upload File", className = "", disabled = false, accept, maxFiles, onFileDrop, onDropRejected, onFileDialogOpen }: Props) {

    const onDrop = useCallback((acceptedFiles: File[], fileRejections: FileRejection[]) => {
        // Keep drop behavior consistent with prior react-dropzone versions:
        // if anything is rejected, ignore the whole drop and keep the current
        // selection. Rejection feedback is surfaced through `onDropRejected`,
        // so `onFileDrop` is only ever called with accepted files.
        const selected = resolveDroppedFiles(acceptedFiles, fileRejections);
        if (selected === null) return;

        onFileDrop(selected);
    }, [onFileDrop]);

    const { getRootProps, getInputProps } = useDropzone({ onDrop, onDropRejected, onFileDialogOpen, disabled, accept, maxFiles });

    return (
        <div className={cn('flex gap-4', className)}>
            <div {...getRootProps()}>
                <input {...getInputProps()} />
                <p className={cn('underline underline-offset-2 text-[#99E4E5]', disabled ? "opacity-30 cursor-text" : "cursor-pointer")}>{title}</p>
            </div>
        </div>
    );
}

export default Dropzone;

import { Trans } from "@lingui/react/macro";
import { Component, ErrorInfo, ReactNode } from 'react';

interface Props {
    children?: ReactNode;
    fallback?: ReactNode;
}

interface State {
    hasError: boolean;
    error: Error | null;
    retryCount: number;
}

export default class ErrorBoundary extends Component<Props, State> {
    public state: State = {
        hasError: false,
        error: null,
        retryCount: 0
    };

    public static getDerivedStateFromError(error: Error): State {
        return {hasError: true, error, retryCount: 0};
    }

    public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
        console.error('Uncaught Error in ErrorBoundary:', error, errorInfo);
    }

    public render() {
        if (this.state.hasError) {
            if (this.props.fallback) return this.props.fallback;

            return (
                <div className="p-4 m-4 border border-error bg-error/10 rounded-box text-error overflow-auto">
                    <h2 className="font-bold text-lg mb-2 flex items-center gap-2">
                        <span className="iconify mdi--alert" aria-hidden="true"></span> <Trans>Ein unerwarteter Fehler ist aufgetreten</Trans>
                    </h2>
                    {/* RT-11: the raw error message is an internal detail (it
                        can carry stack or service information) and must not
                        reach visitors; the caught error stays in the console
                        via componentDidCatch. Offer a way out instead. */}
                    <p className="text-sm mb-4 opacity-80">
                        <Trans>Bitte versuchen Sie es erneut oder kehren Sie zur Startseite zurück.</Trans>
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                        {this.state.retryCount < 3 && (
                            <button
                                className="btn btn-outline btn-error min-h-11"
                                onClick={() => this.setState(s => ({hasError: false, error: null, retryCount: s.retryCount + 1}))}
                            >
                                <Trans>Erneut versuchen</Trans>
                            </button>
                        )}
                        <a href="/" className="link link-primary inline-flex min-h-11 items-center px-2"><Trans>Zur Startseite</Trans></a>
                    </div>
                </div>
            );
        }

        return this.props.children;
    }
}
